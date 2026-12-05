// @ts-nocheck — imports ESM dinâmicos (sinete); tipagem coberta em runtime/homolog.
/**
 * Carrega o A1 de homologação de forma efêmera (path + senha via env).
 * Sem vault, sem log de senha, path obrigatoriamente fora do Git.
 */

import fs from 'node:fs';
import path from 'node:path';

function monorepoRoot(): string {
  const cwd = path.resolve(process.cwd());
  if (fs.existsSync(path.join(cwd, 'packages')) && fs.existsSync(path.join(cwd, 'backend'))) {
    return cwd;
  }
  const parent = path.resolve(cwd, '..');
  if (fs.existsSync(path.join(parent, 'packages')) && fs.existsSync(path.join(parent, 'backend'))) {
    return parent;
  }
  return cwd;
}

export function requireHomologPfxPathOutsideRepo(): string {
  // Aceita alias da PoC 1 (POC_PFX_PATH) para reutilizar o ritual local já validado.
  const pfxEnv =
    process.env.HUB_FISCAL_HOMOLOG_PFX_PATH?.trim() || process.env.POC_PFX_PATH?.trim();
  if (!pfxEnv) {
    throw new Error(
      'HUB_FISCAL_HOMOLOG_PFX_PATH (ou POC_PFX_PATH) não configurado. Emissão live exige A1 efêmero via env (sem upload).',
    );
  }
  const resolved = path.resolve(pfxEnv);
  const root = monorepoRoot();
  if (resolved === root || resolved.startsWith(root + path.sep)) {
    throw new Error(
      'BLOQUEIO: PFX não pode estar dentro do repositório Git. Use path fora do repo (ex.: ~/.local/petmi-fiscal-homolog/).',
    );
  }
  if (!fs.existsSync(resolved)) {
    throw new Error('Arquivo PFX de homologação não encontrado no path informado.');
  }
  return resolved;
}

export function readHomologPfxPassword(): string {
  const file =
    process.env.HUB_FISCAL_HOMOLOG_PFX_PASSWORD_FILE?.trim() ||
    process.env.POC_PFX_PASSWORD_FILE?.trim();
  if (file) {
    const stat = fs.statSync(file);
    if ((stat.mode & 0o077) !== 0) {
      console.warn(
        `[AVISO DE SEGURANÇA] ${file} tem permissões amplas (${(stat.mode & 0o777).toString(8)}). Recomenda-se chmod 600.`,
      );
    }
    return fs.readFileSync(file, 'utf8').replace(/\r?\n$/, '');
  }
  if (process.env.HUB_FISCAL_HOMOLOG_PFX_PASSWORD !== undefined) {
    return process.env.HUB_FISCAL_HOMOLOG_PFX_PASSWORD;
  }
  if (process.env.POC_PFX_PASSWORD !== undefined) {
    return process.env.POC_PFX_PASSWORD;
  }
  throw new Error(
    'Senha do A1 ausente. Defina HUB_FISCAL_HOMOLOG_PFX_PASSWORD_FILE / POC_PFX_PASSWORD_FILE (recomendado) ou rode scripts/hub-fiscal-homolog-a1-bootstrap.sh.',
  );
}

export type EphemeralNfseSession = {
  cliente: {
    autorizar: (dps: string) => Promise<unknown>;
    consultar: (chave: string) => Promise<unknown>;
    cancelar: (pedido: {
      chave: string;
      cMotivo: string;
      xMotivo: string;
      autor?: { CNPJ?: string; CPF?: string };
    }) => Promise<unknown>;
    pdf: (nfseXml: string) => Uint8Array;
  };
  assinador: unknown;
  relogio: { agora: () => Date };
};

/** Abre PFX em memória e monta cliente NFS-e (homologação) com trava de transporte. */
export async function openEphemeralHomologNfseSession(): Promise<EphemeralNfseSession> {
  const pfxPath = requireHomologPfxPathOutsideRepo();
  const password = readHomologPfxPassword();

  const [{ abrirPfx }, { criarTransporteNode }, engine, nfse] = await Promise.all([
    import('sinete/cert'),
    import('sinete/transport'),
    import('@petimi/fiscal-engine'),
    import('@petimi/fiscal-engine/nfse'),
  ]);

  const relogio = { agora: () => new Date() };
  const pfxBytes = new Uint8Array(fs.readFileSync(pfxPath));
  const aberto = await abrirPfx(pfxBytes, { senha: password, relogio });
  const assinador = await aberto.assinador();
  const pem = aberto.tlsPem();
  const transporteBruto = criarTransporteNode({
    identidade: { tipo: 'pem', cadeia: pem.cadeia, chave: pem.chave },
    timeoutMs: 30_000,
  });
  const transporte = {
    async enviar(req: { url: string; body?: string }) {
      engine.assertHomologationOnlyTransport(req.url, req.body, 'homologation_live');
      return transporteBruto.enviar(req as never);
    },
  };

  const cliente = nfse.criarClienteNfseAdaptado({
    transporte: transporte as never,
    ambiente: 'homologacao',
    relogio,
    assinador,
    verAplic: 'PetMiHubFiscal 0.1',
  });

  return { cliente, assinador, relogio };
}

/** Alias usado por consult/cancel/PDF (não precisa do assinador). */
export async function openEphemeralHomologNfseClient() {
  const session = await openEphemeralHomologNfseSession();
  return { cliente: session.cliente, disposeHint: 'ephemeral_in_memory' as const };
}
