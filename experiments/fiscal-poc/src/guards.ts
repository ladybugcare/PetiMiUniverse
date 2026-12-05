import zlib from 'node:zlib';
import type { Transporte } from 'sinete/transport';
import type { PocMode } from './env.js';

export class ErroBloqueioProducao extends Error {
  readonly motivo: string;
  constructor(motivo: string) {
    super(`[BLOQUEIO DE SEGURANÇA — SOMENTE HOMOLOGAÇÃO] ${motivo}`);
    this.name = 'ErroBloqueioProducao';
    this.motivo = motivo;
  }
}

/**
 * Allowlist estrita de hosts permitidos nos testes --live da Etapa 0.
 * Nenhum host fora desta lista pode receber requisições no harness.
 */
export const ALLOWED_LIVE_HOSTS: ReadonlySet<string> = new Set([
  'sefin.producaorestrita.nfse.gov.br',
  'adn.producaorestrita.nfse.gov.br',
  'homologacao.nfce.fazenda.sp.gov.br',
  'homologacao.nfe.fazenda.sp.gov.br',
]);

/** Allowlist estrita no modo --sim (somente simulador em processo). */
export const ALLOWED_SIM_HOSTS: ReadonlySet<string> = new Set([
  'sefaz-sim.invalid',
]);

/** Denylist explícita de endpoints de produção (defesa em profundidade). */
export const BLOCKED_PRODUCTION_HOSTS: ReadonlySet<string> = new Set([
  'sefin.nfse.gov.br',
  'adn.nfse.gov.br',
  'nfce.fazenda.sp.gov.br',
  'nfe.fazenda.sp.gov.br',
]);

function extrairXmlsDoCorpo(body: string | Uint8Array | undefined): string[] {
  if (body === undefined) return [];
  const texto =
    typeof body === 'string' ? body : new TextDecoder('utf-8', { fatal: false }).decode(body);
  const xmls: string[] = [texto];

  // Inspeciona também payloads REST da NFS-e Nacional (JSON com campos *XmlGZipB64)
  if (texto.trimStart().startsWith('{')) {
    try {
      const parsed = JSON.parse(texto) as Record<string, unknown>;
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'string' && /XmlGZipB64$/i.test(k)) {
          try {
            const raw = zlib.gunzipSync(Buffer.from(v, 'base64')).toString('utf8');
            xmls.push(raw);
          } catch {
            // Se não for gzip válido, ignora na inspeção auxiliar
          }
        }
      }
    } catch {
      // Não é JSON válido
    }
  }
  return xmls;
}

/**
 * Garante antes de qualquer chamada de rede que:
 * 1. O host NÃO está na denylist de produção;
 * 2. O host ESTÁ explicitamente na allowlist do modo atual (`--sim` ou `--live` homologação/produção restrita);
 * 3. O payload XML (direto ou GZip+Base64) NÃO contém `<tpAmb>1</tpAmb>` (produção).
 */
export function assertHomologationOnlyRequest(
  url: string,
  body: string | Uint8Array | undefined,
  mode: PocMode,
): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new ErroBloqueioProducao(`URL inválida bloqueada: ${url}`);
  }

  const host = parsed.hostname.toLowerCase();

  if (BLOCKED_PRODUCTION_HOSTS.has(host)) {
    throw new ErroBloqueioProducao(
      `Host de PRODUÇÃO explicitamente bloqueado: ${host} (url=${url})`,
    );
  }

  const allowlist = mode === 'live' ? ALLOWED_LIVE_HOSTS : ALLOWED_SIM_HOSTS;
  if (!allowlist.has(host)) {
    throw new ErroBloqueioProducao(
      `Host '${host}' não está na allowlist permitida para modo '${mode}'. Permitidos: ${[...allowlist].join(', ')}`,
    );
  }

  for (const xml of extrairXmlsDoCorpo(body)) {
    if (/<(?:[a-z0-9_]+:)?tpAmb>\s*1\s*<\/(?:[a-z0-9_]+:)?tpAmb>/i.test(xml)) {
      throw new ErroBloqueioProducao(
        `Payload contém <tpAmb>1</tpAmb> (PRODUÇÃO). Emissão bloqueada antes da rede (host=${host}).`,
      );
    }
  }
}

/**
 * Envolve um Transporte da Sinete com bloqueio irrevogável contra produção.
 * Garante defesa em profundidade: mesmo que algum código tente apontar para produção
 * ou montar XML com tpAmb=1, a exceção ocorre antes de abrir qualquer socket.
 */
export function wrapWithProductionGuard(transporte: Transporte, mode: PocMode): Transporte {
  return {
    ...transporte,
    async enviar(req) {
      assertHomologationOnlyRequest(req.url, req.corpo, mode);
      return transporte.enviar(req);
    },
    ...(transporte.fechar ? { fechar: () => transporte.fechar!() } : {}),
  };
}
