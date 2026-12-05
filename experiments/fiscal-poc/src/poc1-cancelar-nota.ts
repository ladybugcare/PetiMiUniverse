import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { abrirPfx } from 'sinete/cert';
import { type ClienteNfse } from 'sinete/nfse';
import { criarTransporteNode, type IdentidadeTls } from 'sinete/transport';
import { criarRelogioSistema, POC_ROOT, salvarArtefato } from './env.js';
import { wrapWithProductionGuard } from './guards.js';
import { criarClienteNfseAdaptado } from './nfse-20261124/nfse-adapter.js';

/**
 * Cancelamento (e101101) de NFS-e de teste da PoC 1 em Produção Restrita.
 *
 * Aceita a chave de acesso (50 dígitos) via argumento CLI, variável `POC_CHAVE_NFSE`
 * ou prompt interativo (sem hardcodar chaves fiscais reais no código-fonte).
 *
 * Antes de cancelar, confere na SEFIN que: a chave existe, o emitente é o CNPJ do
 * certificado e ainda não há evento 101101 registrado. Só então pede confirmação `CANCELAR`.
 */

const MOTIVO_CANCELAMENTO =
  'Cancelamento de NFS-e de teste da PoC 1 emitida em Producao Restrita (sem valor fiscal)';

function limparCaminhoArrastadoMac(entrada: string): string {
  let s = entrada.trim();
  if ((s.startsWith("'") && s.endsWith("'")) || (s.startsWith('"') && s.endsWith('"'))) {
    s = s.slice(1, -1);
  }
  s = s.replace(/\\ /g, ' ').replace(/\\([()&'"])/g, '$1');
  if (s.startsWith('~/')) s = path.join(os.homedir(), s.slice(2));
  return s;
}

function perguntar(texto: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(texto, (ans) => {
      rl.close();
      resolve(ans.trim());
    });
  });
}

function lerSenhaOculta(promptTexto: string): Promise<string> {
  if (!process.stdin.isTTY) {
    throw new Error('Execute em um terminal interativo para digitar a senha de forma oculta.');
  }
  return new Promise<string>((resolve, reject) => {
    process.stdout.write(promptTexto);
    const stdin = process.stdin;
    const prevRaw = stdin.isRaw;
    stdin.resume();
    if (stdin.setRawMode) stdin.setRawMode(true);
    let senha = '';
    const encerrar = () => {
      stdin.off('data', onData);
      if (stdin.setRawMode) stdin.setRawMode(Boolean(prevRaw));
      stdin.pause();
      process.stdout.write('\n');
    };
    const onData = (buf: Buffer) => {
      for (const char of buf.toString('utf8')) {
        if (char === '\r' || char === '\n') {
          encerrar();
          resolve(senha);
          return;
        } else if (char === '\u0003') {
          encerrar();
          reject(new Error('Operação cancelada pelo usuário (Ctrl+C).'));
          return;
        } else if (char === '\u007f' || char === '\b') {
          senha = senha.slice(0, -1);
        } else {
          senha += char;
        }
      }
    };
    stdin.on('data', onData);
  });
}

function formatarCnpj(cnpj: string): string {
  return `${cnpj.slice(0, 2)}.${cnpj.slice(2, 5)}.${cnpj.slice(5, 8)}/${cnpj.slice(8, 12)}-${cnpj.slice(12)}`;
}

async function main() {
  console.log('========================================================================');
  console.log('  Cancelamento de NFS-e de TESTE — Produção Restrita                    ');
  console.log('========================================================================\n');
  console.log('Nenhuma DPS é emitida por este utilitário.\n');

  const relogio = criarRelogioSistema();

  const pfxInput = await perguntar('Caminho completo do arquivo .pfx (arraste do Finder): ');
  const pfxPath = path.resolve(limparCaminhoArrastadoMac(pfxInput));
  if (!fs.existsSync(pfxPath) || !fs.statSync(pfxPath).isFile()) {
    throw new Error(`Arquivo .pfx não encontrado: ${pfxPath}`);
  }
  const repoRoot = path.resolve(POC_ROOT, '..', '..');
  if (pfxPath.startsWith(repoRoot + path.sep)) {
    throw new Error('O .pfx está dentro do repositório Git. Mova para fora antes de continuar.');
  }

  const senha = await lerSenhaOculta('Senha do certificado A1 (entrada oculta): ');
  if (!senha) throw new Error('Senha vazia.');

  const aberto = await abrirPfx(new Uint8Array(fs.readFileSync(pfxPath)), { senha, relogio });
  if (aberto.validade !== 'valido') {
    throw new Error(`Certificado com status '${aberto.validade}'. A SEFIN recusa.`);
  }
  const cnpj = aberto.identidade.cnpj;
  if (!cnpj) throw new Error('Certificado sem CNPJ ICP-Brasil.');
  console.log(`\nCertificado OK: CNPJ ${formatarCnpj(cnpj)} (válido até ${new Date(aberto.certificado.notAfter).toLocaleDateString('pt-BR')}).`);

  const identidade: IdentidadeTls = { tipo: 'pem', ...aberto.tlsPem() };
  const transporte = wrapWithProductionGuard(
    criarTransporteNode({ identidade, timeoutMs: 30_000 }),
    'live',
  );
  const cliente: ClienteNfse = criarClienteNfseAdaptado({
    transporte,
    ambiente: 'homologacao',
    relogio,
    assinador: await aberto.assinador(),
    verAplic: 'PetMiHubPoC 0.1',
  });

  const chaveCliOuEnv = process.argv[2]?.trim() || process.env.POC_CHAVE_NFSE?.trim() || '';
  const chaveInput = chaveCliOuEnv || (await perguntar('\nChave de acesso da NFS-e a cancelar (50 dígitos): '));
  const chave = chaveInput.replace(/\s/g, '');
  if (!/^\d{50}$/.test(chave)) throw new Error('A chave de acesso precisa ter 50 dígitos.');

  console.log('\nConferindo a nota na SEFIN Produção Restrita...');
  const nota = await cliente.consultar(chave);
  if (!nota) {
    throw new Error('A SEFIN não encontrou essa chave. Nada foi cancelado.');
  }
  const xml = nota.xml;
  const nNFSe = xml.match(/<nNFSe>(\d+)<\/nNFSe>/)?.[1];
  const cnpjEmitente = xml.match(/<emit><CNPJ>(\d{14})<\/CNPJ>/)?.[1];
  const dhProc = xml.match(/<dhProc>([^<]+)<\/dhProc>/)?.[1];
  const vLiq = xml.match(/<vLiq>([^<]+)<\/vLiq>/)?.[1];
  const cLocEmi = xml.match(/<cLocEmi>(\d{7})<\/cLocEmi>/)?.[1] ?? xml.match(/<xLocEmi>([^<]+)<\/xLocEmi>/)?.[1];

  if (cnpjEmitente !== cnpj) {
    throw new Error(
      `O emitente da nota (${cnpjEmitente}) não é o CNPJ do certificado (${cnpj}). Cancelamento interrompido.`,
    );
  }

  const jaCancelada = await cliente.consultarEventos(chave, { tpEvento: '101101', nSeqEvento: 1 });
  if (jaCancelada.length > 0) {
    console.log('\nEssa nota já tem evento de cancelamento (e101101) registrado. Nada a fazer.');
    return;
  }

  console.log('\n========================================================================');
  console.log('  CONFIRMAÇÃO                                                            ');
  console.log('========================================================================');
  console.log('  AMBIENTE:    PRODUÇÃO RESTRITA (tpAmb = 2), sem valor fiscal');
  console.log(`  Chave:       ${chave}`);
  console.log(`  NFS-e nº:    ${nNFSe}`);
  console.log(`  Emitente:    ${formatarCnpj(cnpjEmitente)}`);
  console.log(`  Município:   ${cLocEmi ?? '(não lido)'}`);
  console.log(`  Emitida em:  ${dhProc ?? '(não lido)'}`);
  console.log(`  Valor líq.:  R$ ${vLiq ?? '(não lido)'}`);
  console.log(`  Motivo:      cMotivo=1 (erro na emissão) — "${MOTIVO_CANCELAMENTO}"`);
  console.log('========================================================================\n');

  const digitado = await perguntar('Para cancelar, digite CANCELAR em maiúsculas (qualquer outra coisa aborta): ');
  if (digitado !== 'CANCELAR') {
    console.log('\nCancelamento não realizado.');
    return;
  }

  const res = await cliente.cancelar({
    chave,
    autor: { CNPJ: cnpj },
    cMotivo: '1',
    xMotivo: MOTIVO_CANCELAMENTO,
  });

  const relatorio: Record<string, unknown> = {
    dataExecucao: new Date().toISOString(),
    ambiente: 'PRODUCAO_RESTRITA (tpAmb=2)',
    chaveCancelada: chave,
    nNFSe,
    emitenteCnpj: cnpjEmitente,
  };

  if (res.tipo !== 'autorizado') {
    relatorio.resultado = { ok: false, cStat: res.cStat, xMotivo: res.xMotivo, erros: (res as { erros?: unknown }).erros };
    const caminho = salvarArtefato('poc1-cancelamento-nota1-report.json', JSON.stringify(relatorio, null, 2));
    console.error('\nA SEFIN recusou o cancelamento:');
    console.error(JSON.stringify(res, null, 2));
    console.log(`Relatório: ${caminho}`);
    process.exit(1);
  }

  const eventos = await cliente.consultarEventos(chave, { tpEvento: '101101', nSeqEvento: 1 });
  relatorio.resultado = {
    ok: true,
    idEvento: res.valor.id,
    eventosConsultados: eventos.length,
  };
  const caminho = salvarArtefato('poc1-cancelamento-nota1-report.json', JSON.stringify(relatorio, null, 2));

  console.log('\nPASS — Cancelamento e101101 registrado na Produção Restrita.');
  console.log(`  • Evento: ${res.valor.id}`);
  console.log(`  • Eventos 101101 consultados: ${eventos.length}`);
  console.log(`  • Relatório: ${caminho}`);
}

main().catch((err) => {
  console.error('\n[ERRO NO CANCELAMENTO]:', (err as Error).message);
  process.exit(1);
});
