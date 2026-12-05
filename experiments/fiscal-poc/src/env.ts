import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { abrirPfx } from 'sinete/cert';
import type { Assinador, ContextoDeTempo, Relogio } from 'sinete/core';
import { criarTransporteNode, type IdentidadeTls, type Transporte } from 'sinete/transport';
import {
  certificadoSintetico,
  type CertificadoSintetico,
  pfxSintetico,
} from '@sinete/sefaz-sim';
import { wrapWithProductionGuard } from './guards.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const POC_ROOT = path.resolve(__dirname, '..');
export const OUT_DIR = path.join(POC_ROOT, 'out');

export type PocMode = 'sim' | 'live';

export function parseMode(argv = process.argv.slice(2)): PocMode {
  if (argv.includes('--live')) return 'live';
  return 'sim';
}

export interface PocNfseConfig {
  readonly cnpj: string;
  readonly im?: string;
  readonly xNome: string;
  readonly cMun: string;
  readonly xMun: string;
  readonly uf: 'SP';
  readonly cep: string;
  /** Código de tributação nacional (6 dígitos, ex.: 050801 banho/tosa, 010501 software). */
  readonly cTribNac: string;
  readonly cTribMun?: string;
  readonly cNBS?: string;
  readonly xDescServ: string;
  readonly vServ: string;
  /** 1=Não optante, 2=MEI, 3=ME/EPP Simples Nacional. */
  readonly opSimpNac: '1' | '2' | '3';
  readonly regApTribSN?: '1' | '2' | '3';
  readonly pAliqIssqn?: string;
  readonly incluirIbsCbs: boolean;
}

export interface PocSefazSpConfig {
  readonly cnpj: string;
  readonly ie: string;
  readonly xNome: string;
  readonly cMun: string;
  readonly xMun: string;
  readonly uf: 'SP';
  readonly cep: string;
  readonly respTecCnpj: string;
}

export interface PocNfceSpConfig extends PocSefazSpConfig {
  readonly qrVersion: '2' | '3';
  readonly cscId?: string;
  readonly cscToken?: string;
}

export interface PocNfeSpConfig extends PocSefazSpConfig {
  readonly chaveNfceRefOpcional?: string;
}

/**
 * ATENÇÃO: Dados sintéticos de laboratório para modo --sim.
 * Os códigos fiscais abaixo são placeholders técnicos para validação de schema/fluxo
 * e NÃO equivalem a validação contábil.
 */
export const DEFAULT_SIM_NFSE_CONFIG: PocNfseConfig = {
  cnpj: '11222333000181',
  im: '12345678',
  xNome: 'PETMI CLINICA E PET SHOP LTDA',
  cMun: '3550308', // São Paulo - SP
  xMun: 'Sao Paulo',
  uf: 'SP',
  cep: '01310100',
  cTribNac: '050801',
  xDescServ: 'Banho e Tosa higienica cao porte medio - PoC PetMi Hub (PLACEHOLDER TECNICO)',
  vServ: '120.00',
  opSimpNac: '3',
  regApTribSN: '1',
  incluirIbsCbs: true,
};

export const DEFAULT_SIM_NFCE_CONFIG: PocNfceSpConfig = {
  cnpj: '11222333000181',
  ie: '110042490114',
  xNome: 'PETMI CLINICA E PET SHOP LTDA',
  cMun: '3550308',
  xMun: 'Sao Paulo',
  uf: 'SP',
  cep: '01310100',
  respTecCnpj: '11222333000181',
  qrVersion: '2',
  cscId: '000001',
  cscToken: 'SIMULACAOCSCTOKEN0123456789ABCDEF',
};

export const DEFAULT_SIM_NFE_CONFIG: PocNfeSpConfig = {
  cnpj: '11222333000181',
  ie: '110042490114',
  xNome: 'PETMI CLINICA E PET SHOP LTDA',
  cMun: '3550308',
  xMun: 'Sao Paulo',
  uf: 'SP',
  cep: '01310100',
  respTecCnpj: '11222333000181',
};

function requireEnv(keys: readonly string[], contexto: string): void {
  const missing = keys.filter((k) => !process.env[k]?.trim());
  if (missing.length > 0) {
    throw new Error(
      `Modo --live (${contexto}) exige variáveis locais fora do Git: ${missing.join(', ')}.`,
    );
  }
}

/**
 * Lê a senha do PFX sem expor em histórico de shell sempre que possível:
 * 1. POC_PFX_PASSWORD_FILE (recomendado: arquivo local chmod 600 fora do repo);
 * 2. POC_PFX_PASSWORD (fallback não-interativo);
 * 3. Prompt interativo mascarado no terminal (TTY), sem ecoar caracteres.
 */
async function readPfxPasswordSecure(): Promise<string> {
  const passFile = process.env.POC_PFX_PASSWORD_FILE?.trim();
  if (passFile) {
    const stat = fs.statSync(passFile);
    if ((stat.mode & 0o077) !== 0) {
      console.warn(
        `[AVISO DE SEGURANÇA] ${passFile} tem permissões amplas (${(stat.mode & 0o777).toString(8)}). Recomenda-se chmod 600.`,
      );
    }
    return fs.readFileSync(passFile, 'utf8').replace(/\r?\n$/, '');
  }

  if (process.env.POC_PFX_PASSWORD !== undefined) {
    return process.env.POC_PFX_PASSWORD;
  }

  if (!process.stdin.isTTY) {
    throw new Error(
      'Senha do certificado não informada. Defina POC_PFX_PASSWORD_FILE (recomendado, chmod 600) ou execute em terminal interativo.',
    );
  }

  return new Promise<string>((resolve, reject) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: true,
    });
    process.stdout.write('Senha do certificado A1 (entrada oculta): ');
    const stdin = process.stdin;
    const prevRaw = stdin.isRaw;
    if (stdin.setRawMode) stdin.setRawMode(true);
    let senha = '';
    const onData = (buf: Buffer) => {
      const ch = buf.toString('utf8');
      if (ch === '\r' || ch === '\n') {
        stdin.off('data', onData);
        if (stdin.setRawMode) stdin.setRawMode(Boolean(prevRaw));
        process.stdout.write('\n');
        rl.close();
        resolve(senha);
      } else if (ch === '\u0003') {
        stdin.off('data', onData);
        if (stdin.setRawMode) stdin.setRawMode(Boolean(prevRaw));
        rl.close();
        reject(new Error('Operação cancelada pelo usuário.'));
      } else if (ch === '\u007f' || ch === '\b') {
        senha = senha.slice(0, -1);
      } else {
        senha += ch;
      }
    };
    stdin.on('data', onData);
  });
}

/**
 * Config exclusiva da PoC 1 (NFS-e Nacional Produção Restrita).
 * NÃO exige IE estadual nem CSC de NFC-e — permite rodar isoladamente inclusive com CNPJ da Ladybug Labs.
 */
export function loadLiveConfigNfse(): PocNfseConfig {
  requireEnv(['POC_PFX_PATH', 'POC_CNPJ', 'POC_CMUN', 'POC_CTRIB_NAC'], 'PoC 1 NFS-e Nacional');
  const opSimpNac = (process.env.POC_OP_SIMP_NAC ?? '3') as '1' | '2' | '3';
  return {
    cnpj: process.env.POC_CNPJ!.replace(/\D/g, ''),
    im: process.env.POC_IM?.trim() || undefined,
    xNome: process.env.POC_XNOME ?? 'EMITENTE HOMOLOGACAO NFSE',
    cMun: process.env.POC_CMUN!.replace(/\D/g, ''),
    xMun: process.env.POC_XMUN ?? 'Sao Paulo',
    uf: 'SP',
    cep: (process.env.POC_CEP ?? '01310100').replace(/\D/g, ''),
    cTribNac: process.env.POC_CTRIB_NAC!.replace(/\D/g, ''),
    cTribMun: process.env.POC_CTRIB_MUN?.trim() || undefined,
    cNBS: process.env.POC_CNBS?.replace(/\D/g, '') || undefined,
    xDescServ:
      process.env.POC_XDESC_SERV ??
      'Teste de emissao em Producao Restrita - PoC 1 PetMi Hub (sem valor fiscal)',
    vServ: process.env.POC_VSERV ?? '10.00',
    opSimpNac,
    regApTribSN:
      opSimpNac === '3'
        ? ((process.env.POC_REG_AP_TRIB_SN ?? '1') as '1' | '2' | '3')
        : undefined,
    pAliqIssqn: process.env.POC_PALIQ_ISSQN?.trim() || undefined,
    incluirIbsCbs: process.env.POC_INCLUIR_IBSCBS !== 'false',
  };
}

/**
 * Config exclusiva da PoC 2 (NFC-e 65 SEFAZ-SP Homologação).
 * Exige IE paulista ativa e (para QR v2) CSC de homologação.
 */
export function loadLiveConfigNfce(): PocNfceSpConfig {
  requireEnv(['POC_PFX_PATH', 'POC_CNPJ', 'POC_IE', 'POC_CMUN'], 'PoC 2 NFC-e SEFAZ-SP');
  const qrVersion = (process.env.POC_QR_VERSION ?? '2') as '2' | '3';
  if (qrVersion === '2') {
    requireEnv(['POC_CSC_ID', 'POC_CSC_TOKEN'], 'PoC 2 NFC-e SEFAZ-SP (QR Code v2)');
  }
  return {
    cnpj: process.env.POC_CNPJ!.replace(/\D/g, ''),
    ie: process.env.POC_IE!.replace(/\D/g, ''),
    xNome: process.env.POC_XNOME ?? 'PARCEIRO HOMOLOGACAO SP LTDA',
    cMun: process.env.POC_CMUN!.replace(/\D/g, ''),
    xMun: process.env.POC_XMUN ?? 'Sao Paulo',
    uf: 'SP',
    cep: (process.env.POC_CEP ?? '01310100').replace(/\D/g, ''),
    respTecCnpj: (process.env.POC_RESP_TEC_CNPJ ?? process.env.POC_CNPJ!).replace(/\D/g, ''),
    qrVersion,
    cscId: process.env.POC_CSC_ID?.trim(),
    cscToken: process.env.POC_CSC_TOKEN?.trim(),
  };
}

/**
 * Config exclusiva da PoC 3 (NF-e 55 SEFAZ-SP Homologação).
 * Exige IE paulista ativa; NÃO exige CSC de NFC-e.
 */
export function loadLiveConfigNfe(): PocNfeSpConfig {
  requireEnv(['POC_PFX_PATH', 'POC_CNPJ', 'POC_IE', 'POC_CMUN'], 'PoC 3 NF-e SEFAZ-SP');
  return {
    cnpj: process.env.POC_CNPJ!.replace(/\D/g, ''),
    ie: process.env.POC_IE!.replace(/\D/g, ''),
    xNome: process.env.POC_XNOME ?? 'PARCEIRO HOMOLOGACAO SP LTDA',
    cMun: process.env.POC_CMUN!.replace(/\D/g, ''),
    xMun: process.env.POC_XMUN ?? 'Sao Paulo',
    uf: 'SP',
    cep: (process.env.POC_CEP ?? '01310100').replace(/\D/g, ''),
    respTecCnpj: (process.env.POC_RESP_TEC_CNPJ ?? process.env.POC_CNPJ!).replace(/\D/g, ''),
    chaveNfceRefOpcional: process.env.POC_NFCE_REF_CHAVE?.replace(/\D/g, '') || undefined,
  };
}

export function criarRelogioSistema(): Relogio {
  return { agora: () => new Date() };
}

export function criarRelogioFixo(iso: string): Relogio {
  const base = new Date(iso).getTime();
  let offset = 0;
  return {
    agora: () => {
      const d = new Date(base + offset);
      offset += 1000;
      return d;
    },
  };
}

export function criarTempo(relogio: Relogio): ContextoDeTempo {
  return { emissao: relogio, fatoGerador: relogio };
}

export interface IdentidadeLive {
  readonly assinador: Assinador;
  readonly transporte: Transporte;
  readonly cnpjCertificado?: string;
  readonly validade: string;
}

export async function carregarIdentidadeLive(relogio: Relogio): Promise<IdentidadeLive> {
  const pfxPath = process.env.POC_PFX_PATH!;
  if (!fs.existsSync(pfxPath)) {
    throw new Error(`Arquivo PFX não encontrado no caminho informado (POC_PFX_PATH).`);
  }
  // Garante que o certificado não está dentro do repositório Git
  const repoRoot = path.resolve(POC_ROOT, '..', '..');
  const resolvedPfx = path.resolve(pfxPath);
  if (resolvedPfx.startsWith(repoRoot + path.sep)) {
    throw new Error(
      `[BLOQUEIO DE SEGURANÇA] O arquivo PFX está dentro do repositório Git (${repoRoot}). Mova o certificado para fora do repositório (ex.: ~/.local/petmi-fiscal-homolog/) antes de executar.`,
    );
  }

  const senha = await readPfxPasswordSecure();
  const pfxBytes = new Uint8Array(fs.readFileSync(resolvedPfx));
  const aberto = await abrirPfx(pfxBytes, { senha, relogio });
  const assinador = await aberto.assinador();
  const pem = aberto.tlsPem();
  const identidade: IdentidadeTls = {
    tipo: 'pem',
    cadeia: pem.cadeia,
    chave: pem.chave,
  };
  const transporteBruto = criarTransporteNode({
    identidade,
    timeoutMs: 30_000,
  });
  // Proteção explícita: bloqueia qualquer host de produção ou XML com <tpAmb>1</tpAmb>
  const transporte = wrapWithProductionGuard(transporteBruto, 'live');
  return {
    assinador,
    transporte,
    cnpjCertificado: aberto.identidade.cnpj,
    validade: aberto.validade,
  };
}

export interface IdentidadeSim {
  readonly ac: CertificadoSintetico;
  readonly titular: CertificadoSintetico;
  readonly servidor: CertificadoSintetico;
  readonly pfxRoundTripOk: boolean;
}

export async function criarIdentidadeSim(
  relogio: Relogio,
  cnpj: string,
): Promise<IdentidadeSim> {
  const ac = await certificadoSintetico({ relogio, papel: 'ac' });
  const titular = await certificadoSintetico({
    relogio,
    papel: 'titular',
    cnpj,
    emissor: ac,
    commonName: `PETMI SIM:${cnpj}`,
  });
  const servidor = await certificadoSintetico({
    relogio,
    papel: 'servidor',
    emissor: ac,
    hosts: ['127.0.0.1', 'localhost'],
  });

  // Valida também o parser PFX em memória (@sinete/cert) sem tocar disco (inclusive senha acentuada)
  const senhaSim = 'Sinete@P0C#Ação';
  const pfxBytes = pfxSintetico(titular, senhaSim, { cadeia: [ac] });
  const lido = await abrirPfx(pfxBytes, { senha: senhaSim, relogio });
  const pfxRoundTripOk = lido.identidade.cnpj === cnpj && lido.validade === 'valido';

  return { ac, titular, servidor, pfxRoundTripOk };
}

export function salvarArtefato(nomeArquivo: string, conteudo: string | Uint8Array): string {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const destino = path.join(OUT_DIR, nomeArquivo);
  fs.writeFileSync(destino, conteudo);
  return destino;
}
