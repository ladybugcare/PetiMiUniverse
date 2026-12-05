import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { abrirPfx, montarCadeia, type CertificadoA1 } from 'sinete/cert';
import { conferirAssinatura } from 'sinete/core/xml';
import { danfse, gerarPdf } from 'sinete/da/nfse';
import { type ClienteNfse } from 'sinete/nfse';
import { criarTransporteNode, type IdentidadeTls } from 'sinete/transport';
import {
  criarRelogioSistema,
  criarTempo,
  OUT_DIR,
  POC_ROOT,
  salvarArtefato,
} from './env.js';
import { wrapWithProductionGuard } from './guards.js';
import {
  assinarDps20261124,
  MODULO_SCHEMA_20261124,
  montarDps20261124,
  type DadosDps20261124,
} from './nfse-20261124/build-dps-20261124.js';
import {
  criarClienteNfseAdaptado,
  normalizarIdDpsConsulta,
  resolverEnvioSemRespostaAdaptado,
} from './nfse-20261124/nfse-adapter.js';

// ============================================================================
// Helpers de terminal (macOS-friendly, sem eco de senha, sem logs de segredos)
// ============================================================================

function formatarCnpj(cnpj: string): string {
  const d = cnpj.replace(/\D/g, '');
  if (d.length !== 14) return cnpj;
  return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`;
}

function formatarDataBr(epochMs: number): string {
  return new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'America/Sao_Paulo',
  }).format(new Date(epochMs));
}

function limparCaminhoArrastadoMac(entrada: string): string {
  let s = entrada.trim();
  if ((s.startsWith("'") && s.endsWith("'")) || (s.startsWith('"') && s.endsWith('"'))) {
    s = s.slice(1, -1);
  }
  // Quando arrasta um arquivo do Finder para o Terminal do macOS, espaços vêm escapados como "\ "
  s = s.replace(/\\ /g, ' ').replace(/\\([()&'"])/g, '$1');
  if (s.startsWith('~/')) {
    s = path.join(os.homedir(), s.slice(2));
  }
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
    throw new Error(
      'Este script interativo precisa ser executado em um terminal interativo (TTY) para ler a senha de forma oculta.',
    );
  }
  return new Promise<string>((resolve, reject) => {
    process.stdout.write(promptTexto);
    const stdin = process.stdin;
    const prevRaw = stdin.isRaw;
    stdin.resume();
    if (stdin.setRawMode) stdin.setRawMode(true);
    let senha = '';
    const onData = (buf: Buffer) => {
      const ch = buf.toString('utf8');
      for (const char of ch) {
        if (char === '\r' || char === '\n') {
          stdin.off('data', onData);
          if (stdin.setRawMode) stdin.setRawMode(Boolean(prevRaw));
          stdin.pause();
          process.stdout.write('\n');
          resolve(senha);
          return;
        } else if (char === '\u0003') {
          stdin.off('data', onData);
          if (stdin.setRawMode) stdin.setRawMode(Boolean(prevRaw));
          stdin.pause();
          process.stdout.write('\n');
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

/**
 * Normaliza percentual/valor para o lexical do XSD (`TSDec1V2`, `TSDec2V2`, `TSDec15V2`):
 * vírgula vira ponto e a parte decimal ganha exatamente 2 casas. "6", "6.0" e "6,00" viram "6.00".
 * Devolve undefined quando o texto não é um decimal não negativo ou passa do limite de dígitos inteiros.
 */
function normalizarDecimalXsd(entrada: string, maxInteiros: number): string | undefined {
  const texto = entrada.trim().replace(',', '.');
  const m = /^(\d+)(?:\.(\d+))?$/.exec(texto);
  if (m === null) return undefined;
  const frac = m[2] ?? '';
  if (/[1-9]/.test(frac.slice(2))) return undefined;
  const inteiro = (m[1] ?? '0').replace(/^0+(?=\d)/, '') || '0';
  if (inteiro.length > maxInteiros) return undefined;
  const normalizado = `${inteiro}.${frac.slice(0, 2).padEnd(2, '0')}`;
  const limite =
    maxInteiros === 1
      ? /^(?:0\.\d{2}|[1-9]\.\d{2})$/
      : new RegExp(`^(?:0\\.\\d{2}|[1-9]\\d{0,${maxInteiros - 1}}\\.\\d{2})$`);
  return limite.test(normalizado) ? normalizado : undefined;
}

async function perguntarPercentual(promptTexto: string, padrao: string, maxInteiros: number): Promise<string> {
  for (;;) {
    const bruto = (await perguntar(promptTexto)).trim();
    const normalizado = normalizarDecimalXsd(bruto || padrao, maxInteiros);
    if (normalizado !== undefined) {
      if (bruto && normalizado !== bruto.replace(',', '.')) {
        console.log(`   -> Valor ajustado para o formato exigido pelo schema: ${normalizado}`);
      }
      return normalizado;
    }
    console.log(
      `   -> Informe um número de 0 a ${'9'.repeat(maxInteiros)} com no máximo 2 casas (ex.: ${padrao}). ` +
        'Use ponto ou vírgula.',
    );
  }
}

async function perguntarPercentualOpcional(
  promptTexto: string,
  maxInteiros: number,
): Promise<string | undefined> {
  for (;;) {
    const bruto = (await perguntar(promptTexto)).trim();
    if (!bruto) return undefined;
    const normalizado = normalizarDecimalXsd(bruto, maxInteiros);
    if (normalizado !== undefined) {
      if (normalizado !== bruto.replace(',', '.')) {
        console.log(`   -> Valor ajustado para o formato exigido pelo schema: ${normalizado}`);
      }
      return normalizado;
    }
    console.log(
      `   -> Alíquota inválida. Informe de 0 a ${'9'.repeat(maxInteiros)} com no máximo 2 casas (ex.: 2.00), ou Enter para omitir.`,
    );
  }
}

/**
 * Valida a recuperação sem duplicidade via `GET /dps/{id}` usando o adapter oficial de 42 posições
 * (sem o prefixo `"DPS"`), após uma autorização em Produção Restrita.
 */
async function validarRecuperacaoUnknown(
  cliente: ClienteNfse,
  dpsAssinada: string,
  idDps: string,
  chaveEsperada: string,
): Promise<Record<string, unknown>> {
  console.log('\n[Etapa D] Validando recuperação de resultado desconhecido (UNKNOWN) sem duplicidade...');
  const norm = normalizarIdDpsConsulta(idDps);
  const resolucao = await resolverEnvioSemRespostaAdaptado(cliente, dpsAssinada);
  if (resolucao.acao === 'concluida' && resolucao.chaveAcesso === chaveEsperada) {
    console.log(
      `   PASS — mesma chave recuperada via GET /dps/${norm.idConsulta42} (42 posições, sem prefixo DPS): ${resolucao.chaveAcesso}, zero duplicidade.`,
    );
    return {
      ok: true,
      acao: resolucao.acao,
      formatoId: '42-sem-prefixo-DPS',
      idConsulta42: norm.idConsulta42,
      chaveRecuperada: resolucao.chaveAcesso,
      semDuplicidade: true,
    };
  }
  const detalhe = `Retorno inesperado na recuperação via /dps/${norm.idConsulta42}: acao=${resolucao.acao}`;
  console.log(`   NÃO COMPROVADA nesta rodada — ${detalhe}`);
  console.log('   A nota já autorizada continua válida. O fluxo segue para o DANFSe e o cancelamento.');
  return { ok: false, detalhe };
}

function lerNotaSalva(xml: string): { chave: string; nNFSe: string; idDps: string; cnpj: string } {
  const chave = xml.match(/<infNFSe Id="NFS(\d{50})"/)?.[1];
  const nNFSe = xml.match(/<nNFSe>(\d+)<\/nNFSe>/)?.[1];
  const idDps = xml.match(/<infDPS Id="(DPS[0-9A-Z]{42})"/)?.[1];
  const cnpj = xml.match(/<emit><CNPJ>(\d{14})<\/CNPJ>/)?.[1];
  if (!chave || !nNFSe || !idDps || !cnpj) {
    throw new Error('O XML autorizado salvo não tem chave, número, Id da DPS ou CNPJ do emitente.');
  }
  return { chave, nNFSe, idDps, cnpj };
}

function verificarVersaoNode(): void {
  const [major, minor] = process.versions.node.split('.').map(Number);
  const ok = (major === 20 && minor >= 19) || (major === 22 && minor >= 12) || major > 22;
  console.log(`1. Versão do Node.js: v${process.versions.node} -> ${ok ? 'COMPATÍVEL' : 'INCOMPATÍVEL'}`);
  if (!ok) {
    throw new Error(
      `Node.js v${process.versions.node} não atende ao requisito mínimo (^20.19.0 ou >=22.12.0).\n` +
        'No macOS, atualize com nvm (ex.: `nvm install 22 && nvm use 22`) ou Homebrew (`brew install node@22`).',
    );
  }
}

function explicarRejeicoesComuns(erros: readonly { codigo?: string; descricao?: string }[]): string[] {
  const dicas: string[] = [];
  for (const e of erros) {
    const cod = (e.codigo ?? '').toUpperCase();
    const desc = (e.descricao ?? '').toLowerCase();
    if (cod === 'E1235' || desc.includes('inddest') || desc.includes('finnfse')) {
      dicas.push(
        `[${cod}] Divergência de schema XSD com a Produção Restrita. Verifique o XML gerado em out/poc1-ladybug-dps-live.xml.`,
      );
    } else if (desc.includes('cadastro') || desc.includes('contribuinte') || desc.includes('habilit')) {
      dicas.push(
        `[${cod}] O CNPJ pode ainda não estar cadastrado/habilitado no Portal de Produção Restrita.\n` +
          '  -> Como resolver: acesse https://www.producaorestrita.nfse.gov.br/EmissorNacional/ com o mesmo certificado A1 e conclua o primeiro acesso/configuração cadastral.',
      );
    } else if (desc.includes('simples') || desc.includes('optante') || desc.includes('regime')) {
      dicas.push(
        `[${cod}] Divergência no regime do Simples Nacional (opSimpNac / regApTribSN). Confira no cadastro do Portal de Produção Restrita qual opção está ativa para a Ladybug Labs.`,
      );
    } else if (desc.includes('servi') || desc.includes('ctribnac') || desc.includes('tributa')) {
      dicas.push(
        `[${cod}] Código de serviço (cTribNac) ou parâmetro municipal (cTribMun / alíquota) não aceito para o município/CNAE. Confira na última NFS-e da empresa ou com o contador.`,
      );
    } else if (desc.includes('inscri') && desc.includes('municipal')) {
      dicas.push(
        `[${cod}] O município exige ou validou a Inscrição Municipal (IM). Informe a IM exata da Ladybug Labs (somente números).`,
      );
    } else if (desc.includes('aliquota') || desc.includes('paliq')) {
      dicas.push(
        `[${cod}] Divergência na alíquota de ISSQN (pAliq). No Simples Nacional pelo DAS (regApTribSN=1), normalmente a alíquota não deve ser informada ou segue o parâmetro municipal.`,
      );
    }
  }
  return dicas;
}

// ============================================================================
// Fluxo principal interativo — PoC 1 (Ladybug Labs — Produção Restrita)
// ============================================================================

async function main() {
  console.log('========================================================================');
  console.log('  PoC 1 — NFS-e Nacional (PRODUÇÃO RESTRITA) — Assistente Ladybug Labs  ');
  console.log('========================================================================\n');
  console.log('Garantias de segurança ativas nesta execução:');
  console.log('  • Usa o arquivo .pfx diretamente em memória (NÃO instala no Acesso às Chaves do macOS).');
  console.log('  • Recusa certificados armazenados dentro do repositório Git.');
  console.log('  • Senha lida de forma oculta; NUNCA salva ou imprime senha, chave privada ou .pfx.');
  console.log('  • Validação TLS estrita preservada (sem desabilitar verificação de certificado).');
  console.log('  • Ambiente TRAVADO em PRODUÇÃO RESTRITA (tpAmb=2, sem valor fiscal).');
  console.log('  • Bloqueio explícito contra códigos veterinários/banho e tosa (grupo 05.xx).');
  console.log('  • NÃO exige Inscrição Estadual (IE), CSC ou credenciais das PoCs 2 e 3.\n');

  // 1. Verifica versão do Node.js
  verificarVersaoNode();
  const relogio = criarRelogioSistema();
  const tempo = criarTempo(relogio);

  // 2. Caminho local do arquivo .pfx
  console.log('\n2. Certificado Digital A1 (.pfx)');
  console.log('   Dica macOS: você pode arrastar o arquivo .pfx do Finder direto para esta janela e apertar Enter.');
  const rawPfxInput = await perguntar('   Caminho completo do arquivo .pfx: ');
  const pfxPath = path.resolve(limparCaminhoArrastadoMac(rawPfxInput));

  if (!fs.existsSync(pfxPath)) {
    throw new Error(`Arquivo não encontrado em: ${pfxPath}`);
  }
  const stat = fs.statSync(pfxPath);
  if (!stat.isFile()) {
    throw new Error(`O caminho informado não é um arquivo: ${pfxPath}`);
  }

  // Trava: recusa PFX dentro do repositório Git
  const repoRoot = path.resolve(POC_ROOT, '..', '..');
  if (pfxPath.startsWith(repoRoot + path.sep)) {
    throw new Error(
      `[BLOQUEIO DE SEGURANÇA] O arquivo .pfx está dentro do repositório Git (${repoRoot}).\n` +
        'Mova o arquivo para fora do repositório (ex.: ~/Documentos/certificados-fiscais/ ou ~/.local/petmi-fiscal-homolog/) e execute novamente.',
    );
  }

  // 3. Senha por input oculto + abertura em memória
  const senha = await lerSenhaOculta('   Senha do certificado A1 (entrada oculta): ');
  if (!senha) {
    throw new Error('Nenhuma senha informada. Operação interrompida.');
  }

  console.log('\n3. Validando titularidade, validade e integridade do certificado em memória...');
  const pfxBytes = new Uint8Array(fs.readFileSync(pfxPath));
  let aberto: CertificadoA1;
  try {
    aberto = await abrirPfx(pfxBytes, { senha, relogio, aceitarVencido: true });
  } catch (err) {
    throw new Error(
      `Não foi possível abrir o arquivo .pfx. Verifique se a senha está correta e se o arquivo não está corrompido.\n` +
        `Detalhe técnico: ${(err as Error).message}`,
    );
  }

  const cert = aberto.certificado;
  const cnpjCert = aberto.identidade.cnpj;
  const cnTitular = cert.subject.commonName ?? cert.subject.texto;
  const cnEmissor = cert.issuer.commonName ?? cert.issuer.texto;
  const diasRestantes = Math.floor((cert.notAfter - relogio.agora().getTime()) / (1000 * 60 * 60 * 24));
  const cadeia = await montarCadeia(cert, {
    intermediarias: aberto.certificadosExtras,
    relogio,
  });

  console.log(`   • Titular (CN):     ${cnTitular}`);
  console.log(`   • CNPJ extraído:    ${cnpjCert ? formatarCnpj(cnpjCert) : 'NÃO ENCONTRADO (verifique se é e-CNPJ)'}`);
  console.log(`   • Emissor (AC):     ${cnEmissor}`);
  console.log(`   • Válido de:        ${formatarDataBr(cert.notBefore)}`);
  console.log(`   • Válido até:       ${formatarDataBr(cert.notAfter)} (${diasRestantes} dia(s) restante(s))`);
  console.log(`   • Status validade:  ${aberto.validade.toUpperCase()}`);
  console.log(`   • Cadeia ICP-BR:    ${cadeia.situacao} (${cadeia.cadeia.length} certificado(s) na cadeia)`);

  if (aberto.validade !== 'valido') {
    throw new Error(
      `O certificado está com status '${aberto.validade}'. A SEFIN Nacional recusa certificados fora da validade.`,
    );
  }
  if (!cnpjCert) {
    throw new Error(
      'Este certificado não possui CNPJ ICP-Brasil (OID 2.16.76.1.3.3). Para a Ladybug Labs, utilize o e-CNPJ A1 da empresa.',
    );
  }

  // Testa integridade da chave privada (sem nunca imprimir material sensível)
  const assinador = await aberto.assinador();
  const pem = aberto.tlsPem();
  const identidade: IdentidadeTls = {
    tipo: 'pem',
    cadeia: pem.cadeia,
    chave: pem.chave,
  };
  console.log('   • Integridade A1:   OK (chave privada carregada e pronta para assinatura XMLDSig + mTLS em memória)');

  // Cria transporte protegido contra produção e com TLS estrito (sem desabilitar validação TLS)
  const transporteBruto = criarTransporteNode({
    identidade,
    timeoutMs: 30_000,
  });
  const transporte = wrapWithProductionGuard(transporteBruto, 'live');

  const cliente = criarClienteNfseAdaptado({
    transporte,
    ambiente: 'homologacao',
    relogio,
    assinador,
    verAplic: 'PetMiHubPoC 0.1',
  });

  if (process.argv.includes('--retomar')) {
    await retomarNotaAutorizada(cliente, cnpjCert);
    return;
  }

  // 4. Dados cadastrais + conectividade com a API governamental (ADN + SEFIN Produção Restrita)
  console.log('\n4. Dados cadastrais do emitente (Simples Nacional — sem IE e sem CSC)');
  console.log('   IMPORTANTE: informe o código IBGE exato do município do CNPJ na Receita Federal (evita rejeição E0041).');
  console.log('   Exemplos em SP: 3513009 = Cotia | 3550308 = São Paulo | 3509502 = Campinas | 3505708 = Barueri');
  let cMun = '';
  while (!/^\d{7}$/.test(cMun)) {
    const cMunInput = await perguntar('   Código IBGE do município do emitente (7 dígitos obrigatórios): ');
    cMun = cMunInput.replace(/\D/g, '');
    if (!/^\d{7}$/.test(cMun)) {
      console.log('   -> Informe exatamente 7 dígitos numéricos (ex.: 3513009 para Cotia ou 3550308 para São Paulo).');
    }
  }

  console.log('\n5. Verificando conectividade TLS/mTLS e elegibilidade na Produção Restrita...');
  let convenioInfo: Record<string, unknown> | undefined;
  try {
    const convenio = await cliente.parametros.convenio(cMun);
    if (convenio) {
      convenioInfo = {
        aderenteAmbienteNacional: convenio.aderenteAmbienteNacional,
        aderenteEmissorNacional: convenio.aderenteEmissorNacional,
        aderenteMAN: convenio.aderenteMAN,
        situacaoEmissaoPadraoContribuintesRFB: convenio.situacaoEmissaoPadraoContribuintesRFB,
      };
      console.log('   • ADN Produção Restrita (adn.producaorestrita.nfse.gov.br): CONECTADO (mTLS OK)');
      console.log(`   • Convênio município ${cMun}:`);
      console.log(`       - Aderente ao Ambiente Nacional: ${convenio.aderenteAmbienteNacional ? 'SIM' : 'NÃO'}`);
      console.log(`       - Aderente ao Emissor Nacional:  ${convenio.aderenteEmissorNacional ? 'SIM' : 'NÃO'}`);
      console.log(`       - Aderente ao MAN:               ${convenio.aderenteMAN ? 'SIM' : 'NÃO'}`);
      if (convenio.situacaoEmissaoPadraoContribuintesRFB !== undefined) {
        console.log(
          `       - Situação Emissão Padrão RFB:   ${convenio.situacaoEmissaoPadraoContribuintesRFB}`,
        );
      }
    } else {
      console.log(`   • ADN Produção Restrita: CONECTADO (mTLS OK), mas sem convênio cadastrado para cMun=${cMun} (HTTP 404).`);
      console.log('     Nota: empresas do Simples Nacional podem ainda estar habilitadas conforme regra nacional/Resolução CGSN.');
    }
  } catch (err) {
    throw new Error(
      `Falha ao conectar no ADN de Produção Restrita (adn.producaorestrita.nfse.gov.br): ${(err as Error).message}\n` +
        'Verifique sua conexão de internet, firewall/VPN e se o certificado A1 da ICP-Brasil está válido.',
    );
  }

  // Sonda SEFIN Produção Restrita (GET /dps/<id42 inexistente> — espera undefined/404 com mTLS OK)
  try {
    const dpsSonda = `DPS${cMun}2${cnpjCert}00001000000000000001`;
    await cliente.consultarDps(dpsSonda);
    console.log('   • SEFIN Produção Restrita (sefin.producaorestrita.nfse.gov.br): CONECTADO (mTLS OK, contrato GET /dps 42 pos.)');
  } catch (err) {
    console.log(
      `   • Aviso na sonda SEFIN Produção Restrita: ${(err as Error).message}\n` +
        '     (Se o erro for 401/403, o CNPJ pode precisar de primeiro acesso no Portal de Produção Restrita.)',
    );
  }

  const imInput = await perguntar('\n   Inscrição Municipal (IM) da Ladybug Labs (opcional — Enter para omitir): ');
  const im = imInput.trim() || undefined;

  console.log('\n   Regime de apuração no Simples Nacional (opSimpNac = 3, ME/EPP):');
  console.log('     1 = Todos os tributos (inclusive ISSQN) apurados pelo Simples Nacional (DAS) [mais comum]');
  console.log('     2 = Tributos federais no Simples Nacional e ISSQN apurado por fora (legislação municipal)');
  console.log('     3 = Todos os tributos apurados por fora do Simples Nacional');
  const regApInput = await perguntar('   Escolha regApTribSN [1]: ');
  const regApTribSN = (['1', '2', '3'].includes(regApInput) ? regApInput : '1') as '1' | '2' | '3';

  // 6. Assistente de Código de Serviço (cTribNac) — sem inventar classificação tributária
  console.log('\n6. Identificação do Código de Serviço (cTribNac — 6 dígitos, LC 116)');
  console.log('   IMPORTANTE:');
  console.log('   • Este programa NÃO inventa classificação tributária.');
  console.log('   • Códigos pet/veterinários (grupo 05.xx — ex.: 050101, 050201, 050801) estão BLOQUEADOS para a Ladybug Labs.');
  console.log('   • Onde encontrar o código real da Ladybug Labs:');
  console.log('       1) Na última NFS-e emitida pela Ladybug Labs (campo "Código de Tributação Nacional" ou "Item da Lista LC 116");');
  console.log('       2) No comprovante de Inscrição Municipal (CCM) da prefeitura;');
  console.log('       3) Com a contabilidade da empresa.');
  console.log('   • Referência informativa (apenas para conferir se bate com seu cadastro — grupo 01 Informática):');
  console.log('       010101 = Análise e desenvolvimento de sistemas | 010301 = Processamento/armazenamento/hospedagem');
  console.log('       010401 = Elaboração de programas | 010501 = Licenciamento/cessão de direito de uso de software');
  console.log('       010601 = Assessoria e consultoria em informática | 010701 = Suporte técnico em informática\n');

  const hojeIso = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(
    relogio.agora(),
  );
  let cTribNac = '';
  let cTribMun: string | undefined;
  let aliquotaInfoAdn: unknown;

  while (!cTribNac) {
    const rawCod = await perguntar('   Informe o cTribNac (6 dígitos, ex. 010501) para consultar no ADN: ');
    const limpo = rawCod.replace(/\D/g, '');
    if (!/^\d{6}$/.test(limpo)) {
      console.log('   -> Informe exatamente 6 dígitos numéricos (ex.: 010501 ou 01.05.01).');
      continue;
    }
    if (limpo.startsWith('05')) {
      console.log(
        '   -> [BLOQUEADO] Códigos do grupo 05 (serviços veterinários / banho e tosa) NÃO podem ser usados no teste da Ladybug Labs.',
      );
      continue;
    }

    const codFormatado = `${limpo.slice(0, 2)}.${limpo.slice(2, 4)}.${limpo.slice(4, 6)}`;
    console.log(`   Consultando ${codFormatado} no ADN de Produção Restrita para o município ${cMun}...`);
    try {
      const aliqs = await cliente.parametros.aliquota(cMun, `${codFormatado}.000`, hojeIso);
      if (aliqs && aliqs.length > 0) {
        aliquotaInfoAdn = aliqs;
        console.log(`   -> Código ${codFormatado} ENCONTRADO na parametrização do município ${cMun}:`);
        for (const a of aliqs) {
          console.log(
            `      incidência=${a.incidencia}, alíquota=${a.aliquota}%, vigência=${a.inicio}${a.fim ? ` até ${a.fim}` : ' em diante'}`,
          );
        }
      } else {
        const hist = await cliente.parametros.historicoAliquotas(cMun, `${codFormatado}.000`);
        if (hist && hist.length > 0) {
          aliquotaInfoAdn = hist;
          console.log(`   -> Histórico encontrado no ADN para ${codFormatado} (${hist.length} registro(s)).`);
        } else {
          console.log(
            `   -> O ADN não retornou alíquota parametrizada para ${codFormatado}.000 no município ${cMun} (404).`,
          );
          console.log(
            '      Isso pode ocorrer se o município usar desdobramento municipal (cTribMun) ou não tiver parametrizado esse item em Produção Restrita.',
          );
        }
      }
    } catch (err) {
      console.log(`   -> Não foi possível consultar a alíquota no ADN agora: ${(err as Error).message}`);
    }

    const usar = (await perguntar(`   Usar o código ${limpo} (${codFormatado}) nesta emissão de teste? (s/N): `)).toLowerCase();
    if (usar === 's' || usar === 'sim') {
      cTribNac = limpo;
    }
  }

  const cTribMunInput = await perguntar('   Código de tributação municipal (cTribMun, 3 dígitos, opcional — Enter para omitir): ');
  cTribMun = cTribMunInput.trim() || undefined;

  const cNbsInput = await perguntar('   Código NBS (9 dígitos, opcional — Enter para omitir): ');
  const cNBS = cNbsInput.replace(/\D/g, '') || undefined;

  const pAliqIssqn = await perguntarPercentualOpcional(
    '   Alíquota ISSQN (pAliq, opcional — no Simples via DAS deixe em branco, Enter para omitir): ',
    1,
  );

  const pTotTribSN = await perguntarPercentual(
    '   Percentual aproximado de tributos do Simples Nacional (pTotTribSN, Lei 12.741) [6.00]: ',
    '6.00',
    2,
  );

  const vServ = await perguntarPercentual(
    '   Valor simbólico de teste do serviço (em R$) [1.00]: ',
    '1.00',
    15,
  );

  const xDescInput = await perguntar(
    '   Descrição do serviço de teste [Teste tecnico de integracao NFS-e Producao Restrita - sem valor fiscal]: ',
  );
  const xDescServ =
    xDescInput.trim() || 'Teste tecnico de integracao NFS-e Producao Restrita - sem valor fiscal';

  const incluirIbsInput = (
    await perguntar('   Incluir grupo opcional <IBSCBS> de teste (schema 20261124)? (s/N) [N]: ')
  ).toLowerCase();
  const incluirIbsCbs = incluirIbsInput === 's' || incluirIbsInput === 'sim';

  const serie = '1';
  const nDPS = String((Math.floor(Date.now() / 1000) % 899_999) + 100_000);

  // 7. Apresentação dos dados fiscais NÃO sensíveis antes da transmissão
  console.log('\n========================================================================');
  console.log('  CONFIRMAÇÃO ANTES DA TRANSMISSÃO (SOMENTE DADOS NÃO SENSÍVEIS)        ');
  console.log('========================================================================');
  console.log('  AMBIENTE:         EXCLUSIVAMENTE PRODUÇÃO RESTRITA (tpAmb = 2)');
  console.log('  HOST SEFIN:       https://sefin.producaorestrita.nfse.gov.br');
  console.log('  VALOR FISCAL:     NENHUM (homologação / testes)');
  console.log(`  SCHEMA XSD:       ${MODULO_SCHEMA_20261124} (pacote oficial 24/11/2026 — validação estrita)`);
  console.log(`  Emitente (CNPJ):  ${formatarCnpj(cnpjCert)} (${cnTitular})`);
  console.log(`  Município (cMun): ${cMun}`);
  console.log(`  Inscrição Mun.:   ${im ?? '(omitida)'}`);
  console.log(`  Regime Simples:   opSimpNac=3 (ME/EPP) | regApTribSN=${regApTribSN} | regEspTrib=0`);
  console.log(`  Série / nDPS:     ${serie} / ${nDPS}`);
  console.log(`  finNFSe / indDest: finNFSe=0 (regular) | indDest=0 (destinatário = tomador)`);
  console.log(`  Tomador (teste):  CPF 111.444.777-35 — Tomador Teste Producao Restrita`);
  console.log(`  Serviço:          cTribNac=${cTribNac}${cTribMun ? ` | cTribMun=${cTribMun}` : ''}${cNBS ? ` | cNBS=${cNBS}` : ''}`);
  console.log(`  Descrição:        ${xDescServ}`);
  console.log(`  Valor (vServ):    R$ ${vServ}`);
  console.log(`  ISSQN / Trib.:    tribISSQN=1 | tpRetISSQN=1${pAliqIssqn ? ` | pAliq=${pAliqIssqn}%` : ' | pAliq=(omitida)'} | pTotTribSN=${pTotTribSN}%`);
  console.log(`  Grupo <IBSCBS>:   ${incluirIbsCbs ? 'SIM (placeholder técnico CST=000, cClassTrib=000001)' : 'NÃO (omitido)'}`);
  console.log('========================================================================\n');

  const confirma = (
    await perguntar('Confirma a transmissão desta DPS de teste para a PRODUÇÃO RESTRITA? (s/N): ')
  ).toLowerCase();
  if (confirma !== 's' && confirma !== 'sim') {
    console.log('\nTransmissão cancelada pelo usuário. Nenhuma DPS foi enviada.');
    return;
  }

  // Estrutura de relatório (100% livre de segredos)
  const report: Record<string, unknown> = {
    dataExecucao: new Date().toISOString(),
    ambiente: 'PRODUCAO_RESTRITA (tpAmb=2)',
    schemaModulo: MODULO_SCHEMA_20261124,
    emitenteCnpj: cnpjCert,
    cMun,
    cTribNac,
    opSimpNac: '3',
    regApTribSN,
    incluirIbsCbs,
    convenioAdn: convenioInfo ?? null,
    aliquotaAdn: aliquotaInfoAdn ?? null,
    etapas: {} as Record<string, unknown>,
  };
  const etapas = report.etapas as Record<string, unknown>;

  const montarEntradaDps = (
    numDps: string,
    substituicao?: { chSubstda: string; cMotivo: '05'; xMotivo: string },
  ): DadosDps20261124 => ({
    serie,
    nDPS: numDps,
    cLocEmi: cMun,
    finNFSe: '0',
    indDest: '0',
    ...(substituicao ? { substituicao } : {}),
    prestador: {
      CNPJ: cnpjCert,
      ...(im ? { IM: im } : {}),
      regTrib: {
        opSimpNac: '3',
        regApTribSN,
        regEspTrib: '0',
      },
    },
    tomador: {
      CPF: '11144477735',
      xNome: 'Tomador Teste Producao Restrita',
    },
    servico: {
      local: { cLocPrestacao: cMun },
      cTribNac,
      ...(cTribMun ? { cTribMun } : {}),
      ...(cNBS ? { cNBS } : {}),
      xDescServ,
    },
    valores: { vServ },
    tributacao: {
      issqn: {
        tribISSQN: '1',
        tpRetISSQN: '1',
        ...(pAliqIssqn ? { pAliq: pAliqIssqn } : {}),
      },
      totTrib: { pTotTribSN },
    },
    ...(incluirIbsCbs
      ? {
          ibsCbs: {
            indFinal: '1',
            cIndOp: '100301',
            classificacao: { CST: '000', cClassTrib: '000001' },
          },
        }
      : {}),
  });

  // Etapa A — Montagem + Validação XSD estrita (20261124) + Assinatura XMLDSig
  console.log('\n[Etapa A] Montando, validando no XSD 20261124 e assinando a DPS...');
  const montagem = await montarDps20261124(montarEntradaDps(nDPS), {
    ambiente: 'homologacao',
    tempo,
    verAplic: 'PetMiHubPoC 0.1',
  });
  if (!montagem.ok) {
    etapas.montagem = { ok: false, ocorrencias: montagem.ocorrencias };
    salvarArtefato('poc1-ladybug-live-report.json', JSON.stringify(report, null, 2));
    throw new Error(`Falha na validação XSD 20261124: ${JSON.stringify(montagem.ocorrencias, null, 2)}`);
  }
  const dpsAssinada = await assinarDps20261124(montagem.valor, assinador);
  const confAss = await conferirAssinatura(dpsAssinada, { id: montagem.valor.id, elemento: 'infDPS' });
  if (!confAss.ok) {
    throw new Error(`Assinatura XMLDSig não verificou localmente: ${confAss.motivo}`);
  }
  const dpsPath = salvarArtefato('poc1-ladybug-dps-live.xml', dpsAssinada);
  console.log(`   PASS — DPS assinada e validada no XSD (${montagem.valor.modulo}), Id=${montagem.valor.id}`);
  console.log(`   Arquivo salvo: ${dpsPath}`);
  etapas.montagem = { ok: true, idDps: montagem.valor.id, bytes: dpsAssinada.length };

  // Etapa B — Emissão de NFS-e de teste (POST /nfse)
  console.log('\n[Etapa B] Transmitindo DPS para a SEFIN Produção Restrita (POST /nfse)...');
  const resEmissao = await cliente.autorizar(dpsAssinada);
  if (resEmissao.tipo !== 'autorizado') {
    etapas.emissao = { ok: false, retorno: resEmissao };
    const reportPath = salvarArtefato('poc1-ladybug-live-report.json', JSON.stringify(report, null, 2));
    console.error('\n[REJEIÇÃO DA SEFIN PRODUÇÃO RESTRITA]');
    console.error(JSON.stringify(resEmissao, null, 2));
    const errosLista: readonly { codigo?: string; descricao?: string }[] =
      'erros' in resEmissao && Array.isArray(resEmissao.erros)
        ? resEmissao.erros
        : [{ codigo: resEmissao.cStat, descricao: resEmissao.xMotivo }];
    const dicas = explicarRejeicoesComuns(errosLista);
    if (dicas.length > 0) {
      console.log('\nDiagnóstico em linguagem simples:');
      for (const d of dicas) console.log(`  • ${d}`);
    }
    console.log(`\nRelatório de diagnóstico salvo em: ${reportPath}`);
    process.exit(1);
  }

  const chaveNota1 = resEmissao.valor.chaveAcesso;
  const nfseXml1 = resEmissao.valor.xml;
  const nfsePath1 = salvarArtefato('poc1-ladybug-nfse-autorizada-live.xml', nfseXml1);
  console.log(`   PASS — NFS-e AUTORIZADA em Produção Restrita!`);
  console.log(`   • Número NFS-e:    ${resEmissao.valor.nNFSe}`);
  console.log(`   • Chave de Acesso: ${chaveNota1}`);
  console.log(`   • XML autorizado:  ${nfsePath1} (${nfseXml1.length} bytes)`);
  etapas.emissao = {
    ok: true,
    chaveAcesso: chaveNota1,
    nNFSe: resEmissao.valor.nNFSe,
    xmlBytes: nfseXml1.length,
    alertas: resEmissao.valor.alertas,
  };

  // Etapa C — Consulta da nota autorizada (GET /nfse/{chaveAcesso})
  console.log('\n[Etapa C] Consultando a NFS-e autorizada (GET /nfse/{chave})...');
  const consultada = await cliente.consultar(chaveNota1);
  if (!consultada || consultada.chaveAcesso !== chaveNota1) {
    etapas.consulta = { ok: false };
    throw new Error(`Consulta GET /nfse/${chaveNota1} não retornou a nota esperada.`);
  }
  console.log(`   PASS — Nota consultada e confirmada (${consultada.xml.length} bytes).`);
  etapas.consulta = { ok: true, xmlBytes: consultada.xml.length };

  etapas.recuperacaoUnknown = await validarRecuperacaoUnknown(
    cliente,
    dpsAssinada,
    montagem.valor.id,
    chaveNota1,
  );

  // Etapa E — Geração local do DANFSe v2 PDF
  console.log('\n[Etapa E] Gerando DANFSe v2 PDF a partir do XML autorizado...');
  const pdfAut = await gerarPdf(danfse(nfseXml1));
  const pdfAutPath = salvarArtefato('poc1-ladybug-danfse-autorizada-live.pdf', pdfAut);
  console.log(`   PASS — DANFSe v2 gerado: ${pdfAutPath} (${pdfAut.byteLength} bytes)`);
  etapas.danfseAutorizada = { ok: true, bytes: pdfAut.byteLength };

  // Etapa F — Substituição (opcional/se suportada)
  let chaveParaCancelar = chaveNota1;
  let nfseXmlParaCancelar = nfseXml1;

  const testarSubst = (
    await perguntar('\n[Etapa F] Deseja testar também a SUBSTITUIÇÃO desta nota de teste (emite nota 2 e cancela nota 1 por e105102)? (S/n): ')
  ).toLowerCase();
  if (testarSubst !== 'n' && testarSubst !== 'nao' && testarSubst !== 'não') {
    const nDpsSubst = String(Number(nDPS) + 1);
    const montSubst = await montarDps20261124(
      montarEntradaDps(nDpsSubst, {
        chSubstda: chaveNota1,
        cMotivo: '05',
        xMotivo: 'Substituicao de teste da PoC 1 em Producao Restrita',
      }),
      { ambiente: 'homologacao', tempo, verAplic: 'PetMiHubPoC 0.1' },
    );
    if (!montSubst.ok) {
      console.log(`   AVISO — Falha ao montar DPS substituta: ${JSON.stringify(montSubst.ocorrencias)}`);
      etapas.substituicao = { ok: false, motivo: 'montagem', ocorrencias: montSubst.ocorrencias };
    } else {
      const dpsSubstAssinada = await assinarDps20261124(montSubst.valor, assinador);
      salvarArtefato('poc1-ladybug-dps-substituta-live.xml', dpsSubstAssinada);
      const resSubst = await cliente.substituir(dpsSubstAssinada);
      if (resSubst.tipo === 'autorizado') {
        const chaveNota2 = resSubst.valor.chaveAcesso;
        salvarArtefato('poc1-ladybug-nfse-substituta-live.xml', resSubst.valor.xml);
        const evSubst = await cliente.consultarEventos(chaveNota1, {
          tpEvento: '105102',
          nSeqEvento: 1,
        });
        console.log(`   PASS — Substituição autorizada! Nova chave=${chaveNota2}, nNFSe=${resSubst.valor.nNFSe}`);
        console.log(`   • Evento e105102 (cancelamento por substituição) na nota 1: ${evSubst.length} evento(s)`);
        etapas.substituicao = {
          ok: true,
          chaveSubstituida: chaveNota1,
          chaveSubstituta: chaveNota2,
          nNFSeSubstituta: resSubst.valor.nNFSe,
          eventos105102: evSubst.length,
        };
        chaveParaCancelar = chaveNota2;
        nfseXmlParaCancelar = resSubst.valor.xml;
      } else {
        console.log(
          `   NÃO SUPORTADA / RECUSADA no cenário de teste: ${resSubst.cStat} — ${resSubst.xMotivo}`,
        );
        console.log('   Prosseguindo normalmente com o cancelamento (e101101) da nota original.');
        etapas.substituicao = { ok: false, retorno: resSubst };
      }
    }
  } else {
    etapas.substituicao = { ok: null, puladaPeloUsuario: true };
  }

  // Etapa G — Cancelamento (e101101) + consulta de evento + DANFSe cancelada
  console.log(`\n[Etapa G] Cancelando a NFS-e de teste ativa (${chaveParaCancelar}) via evento e101101...`);
  const resCanc = await cliente.cancelar({
    chave: chaveParaCancelar,
    autor: { CNPJ: cnpjCert },
    cMotivo: '1',
    xMotivo: 'Cancelamento de teste da PoC 1 PetMi Hub em Producao Restrita',
  });
  if (resCanc.tipo !== 'autorizado') {
    etapas.cancelamento = { ok: false, retorno: resCanc };
    const reportPath = salvarArtefato('poc1-ladybug-live-report.json', JSON.stringify(report, null, 2));
    console.error('\n[REJEIÇÃO NO CANCELAMENTO e101101]');
    console.error(JSON.stringify(resCanc, null, 2));
    console.log(`Relatório salvo em: ${reportPath}`);
    process.exit(1);
  }
  const eventosCanc = await cliente.consultarEventos(chaveParaCancelar, {
    tpEvento: '101101',
    nSeqEvento: 1,
  });
  const pdfCanc = await gerarPdf(danfse(nfseXmlParaCancelar, { cancelamento: resCanc.valor.xml }));
  const pdfCancPath = salvarArtefato('poc1-ladybug-danfse-cancelada-live.pdf', pdfCanc);

  console.log(`   PASS — Cancelamento e101101 registrado! Id=${resCanc.valor.id}`);
  console.log(`   • Consulta evento 101101/1: ${eventosCanc.length} evento(s)`);
  console.log(`   • DANFSe cancelada PDF:     ${pdfCancPath} (${pdfCanc.byteLength} bytes)`);
  etapas.cancelamento = {
    ok: true,
    chaveCancelada: chaveParaCancelar,
    idEvento: resCanc.valor.id,
    eventosConsultados: eventosCanc.length,
    danfseCanceladaPdfBytes: pdfCanc.byteLength,
  };

  const reportPath = salvarArtefato('poc1-ladybug-live-report.json', JSON.stringify(report, null, 2));
  console.log('\n========================================================================');
  console.log('  PoC 1 — LADYBUG LABS (PRODUÇÃO RESTRITA): CONCLUÍDA COM SUCESSO!      ');
  console.log('========================================================================');
  console.log(`  Relatório não sensível salvo em: ${reportPath}`);
  console.log('  Nenhuma nota de teste ficou ativa (todas foram substituídas/canceladas).');
  console.log('  Gate 0 permanece fechado até conclusão das PoCs 2/3 e validação contábil.\n');
}

/**
 * Retomada operacional de uma NFS-e JÁ AUTORIZADA salva localmente em `out/`:
 * - Não transmite nova DPS nem cria novo `nDPS`; apenas exercita consulta de recuperação
 *   (`GET /dps/{id42}`), geração local do DANFSe e o cancelamento `e101101`.
 * - Difere dos testes completos de falhas distribuídas (`npm run test:nfse:idempotency`),
 *   que validam trava (`TransmissaoStore`), persistência pré-envio dos bytes assinados,
 *   timeout antes/depois, crash/restart, concorrência, indisponibilidade 503 e falhas em
 *   substituição/cancelamento sem jamais trocar a identidade fiscal.
 */
async function retomarNotaAutorizada(cliente: ClienteNfse, cnpjCert: string): Promise<void> {
  const xmlPath = path.join(OUT_DIR, 'poc1-ladybug-nfse-autorizada-live.xml');
  const dpsPath = path.join(OUT_DIR, 'poc1-ladybug-dps-live.xml');
  if (!fs.existsSync(xmlPath) || !fs.existsSync(dpsPath)) {
    throw new Error(
      'Não há nota autorizada salva para retomar. Os arquivos ficam em experiments/fiscal-poc/out/.',
    );
  }
  const nfseXml = fs.readFileSync(xmlPath, 'utf8');
  const dpsAssinada = fs.readFileSync(dpsPath, 'utf8');
  const nota = lerNotaSalva(nfseXml);
  if (nota.cnpj !== cnpjCert) {
    throw new Error('O certificado aberto não é o do emitente da nota salva. Retomada interrompida.');
  }
  console.log('\nRetomada da nota já autorizada. Nenhuma DPS nova será transmitida.');
  console.log(`   • NFS-e nº ${nota.nNFSe}`);
  console.log(`   • Chave: ${nota.chave}`);
  console.log('   • Ambiente: PRODUÇÃO RESTRITA');

  const etapas: Record<string, unknown> = {};
  etapas.recuperacaoUnknown = await validarRecuperacaoUnknown(cliente, dpsAssinada, nota.idDps, nota.chave);

  console.log('\n[Etapa E] Gerando DANFSe v2 PDF a partir do XML autorizado...');
  const pdfAut = await gerarPdf(danfse(nfseXml));
  const pdfAutPath = salvarArtefato('poc1-ladybug-danfse-autorizada-live.pdf', pdfAut);
  console.log(`   PASS — DANFSe v2 gerado: ${pdfAutPath} (${pdfAut.byteLength} bytes)`);
  etapas.danfseAutorizada = { ok: true, bytes: pdfAut.byteLength };
  etapas.substituicao = { ok: null, puladaNaRetomada: true };

  console.log(`\n[Etapa G] Cancelando a NFS-e de teste nº ${nota.nNFSe} via evento e101101...`);
  const resCanc = await cliente.cancelar({
    chave: nota.chave,
    autor: { CNPJ: cnpjCert },
    cMotivo: '1',
    xMotivo: 'Cancelamento de teste da PoC 1 PetMi Hub em Producao Restrita',
  });
  if (resCanc.tipo !== 'autorizado') {
    etapas.cancelamento = { ok: false, retorno: resCanc };
    salvarArtefato(
      'poc1-ladybug-live-report.json',
      JSON.stringify({ retomada: true, ambiente: 'PRODUCAO_RESTRITA (tpAmb=2)', etapas }, null, 2),
    );
    throw new Error(`Cancelamento recusado: ${resCanc.cStat} — ${resCanc.xMotivo}`);
  }
  const eventosCanc = await cliente.consultarEventos(nota.chave, { tpEvento: '101101', nSeqEvento: 1 });
  const pdfCanc = await gerarPdf(danfse(nfseXml, { cancelamento: resCanc.valor.xml }));
  const pdfCancPath = salvarArtefato('poc1-ladybug-danfse-cancelada-live.pdf', pdfCanc);
  console.log(`   PASS — Cancelamento e101101 registrado. Eventos consultados: ${eventosCanc.length}`);
  console.log(`   • DANFSe cancelada: ${pdfCancPath}`);
  etapas.cancelamento = { ok: true, chaveCancelada: nota.chave, eventosConsultados: eventosCanc.length };
  const reportPath = salvarArtefato(
    'poc1-ladybug-live-report.json',
    JSON.stringify({ retomada: true, ambiente: 'PRODUCAO_RESTRITA (tpAmb=2)', etapas }, null, 2),
  );
  console.log(`\nNota de teste cancelada. Relatório: ${reportPath}`);
}

main().catch((err) => {
  console.error('\n[ERRO NA POC 1 INTERATIVA]:', (err as Error).message);
  process.exit(1);
});
