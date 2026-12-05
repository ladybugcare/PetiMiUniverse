/**
 * Guards de transporte do motor fiscal (DEV-FISCAL-001 / Fatia 2).
 *
 * Evolução segura de `experiments/fiscal-poc/src/guards.ts`, alinhada a
 * `@petimi/fiscal-contracts` (allowlist/denylist e trava compilada de produção).
 * A PoC original permanece intacta.
 */

import zlib from 'node:zlib';
import type { Transporte } from 'sinete/transport';
import {
  FISCAL_HOMOLOGATION_HOSTS_ALLOWLIST,
  FISCAL_PRODUCTION_HOSTS_DENYLIST,
  checkNonProductionFiscalTarget,
} from '@petimi/fiscal-contracts';

export class ErroBloqueioProducaoEngine extends Error {
  readonly motivo: string;
  constructor(motivo: string) {
    super(`[BLOQUEIO DE SEGURANÇA — SOMENTE HOMOLOGAÇÃO] ${motivo}`);
    this.name = 'ErroBloqueioProducaoEngine';
    this.motivo = motivo;
  }
}

export type FiscalEngineTransportMode = 'sim' | 'homologation_live';

const SIM_HOSTS = new Set(['sefaz-sim.invalid']);

function extractXmlsFromBody(body: string | Uint8Array | undefined): string[] {
  if (body === undefined) return [];
  const texto =
    typeof body === 'string' ? body : new TextDecoder('utf-8', { fatal: false }).decode(body);
  const xmls: string[] = [texto];

  if (texto.trimStart().startsWith('{')) {
    try {
      const parsed = JSON.parse(texto) as Record<string, unknown>;
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'string' && /XmlGZipB64$/i.test(k)) {
          try {
            const raw = zlib.gunzipSync(Buffer.from(v, 'base64')).toString('utf8');
            xmls.push(raw);
          } catch {
            /* ignore gzip inválido */
          }
        }
      }
    } catch {
      /* não é JSON */
    }
  }
  return xmls;
}

/**
 * Fail-closed antes de qualquer socket: denylist de produção, allowlist do modo,
 * bloqueio de `<tpAmb>1</tpAmb>` e alinhamento com `checkNonProductionFiscalTarget`.
 */
export function assertHomologationOnlyTransport(
  url: string,
  body: string | Uint8Array | undefined,
  mode: FiscalEngineTransportMode,
): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new ErroBloqueioProducaoEngine(`URL inválida bloqueada: ${url}`);
  }

  const host = parsed.hostname.toLowerCase();

  if (FISCAL_PRODUCTION_HOSTS_DENYLIST.includes(host)) {
    throw new ErroBloqueioProducaoEngine(
      `Host de PRODUÇÃO explicitamente bloqueado: ${host} (url=${url})`,
    );
  }

  const allowlist =
    mode === 'homologation_live'
      ? new Set(FISCAL_HOMOLOGATION_HOSTS_ALLOWLIST.filter((h) => h !== 'sefaz-sim.invalid'))
      : SIM_HOSTS;

  if (!allowlist.has(host)) {
    throw new ErroBloqueioProducaoEngine(
      `Host '${host}' fora da allowlist do modo '${mode}'.`,
    );
  }

  const targetCheck = checkNonProductionFiscalTarget({
    tpAmb: 2,
    environment: 'homologation',
    model: 'nfse',
    endpointHost: host,
  });
  if (!targetCheck.allowed) {
    throw new ErroBloqueioProducaoEngine(targetCheck.message);
  }

  for (const xml of extractXmlsFromBody(body)) {
    if (/<(?:[a-z0-9_]+:)?tpAmb>\s*1\s*<\/(?:[a-z0-9_]+:)?tpAmb>/i.test(xml)) {
      throw new ErroBloqueioProducaoEngine(
        `Payload contém <tpAmb>1</tpAmb> (produção). Bloqueado incondicionalmente.`,
      );
    }
  }
}

/** Wrapper de transporte que aplica `assertHomologationOnlyTransport` em todo `enviar`. */
export function wrapWithProductionGuard(
  transporte: Transporte,
  mode: FiscalEngineTransportMode,
): Transporte {
  return {
    ...transporte,
    async enviar(pedido) {
      assertHomologationOnlyTransport(pedido.url, pedido.corpo, mode);
      return transporte.enviar(pedido);
    },
    ...(transporte.fechar ? { fechar: () => transporte.fechar!() } : {}),
  };
}
