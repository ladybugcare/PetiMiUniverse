import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { conferirAssinatura } from 'sinete/core/xml';
import { danfse, gerarPdf } from 'sinete/da/nfse';
import { lerChaveNfse } from 'sinete/nfse';
import { OUT_DIR, POC_ROOT } from '../env.js';

function maskCnpj(cnpj: string): string {
  return `${cnpj.slice(0, 2)}.***.***/${cnpj.slice(8, 12)}-${cnpj.slice(12)}`;
}

function extrairTextosDoPdf(pdfBytes: Uint8Array): string[] {
  const raw = Buffer.from(pdfBytes).toString('latin1');
  const textos: string[] = [];
  for (const m of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    try {
      const dec = zlib.inflateSync(Buffer.from(m[1]!, 'latin1')).toString('latin1');
      for (const t of dec.matchAll(/\(([^)\\]*(?:\\.[^)\\]*)*)\)\s*Tj/g)) {
        const unescaped = t[1]!
          .replace(/\\([()\\])/g, '$1')
          .replace(/\\([0-7]{3})/g, (_, oct: string) => String.fromCharCode(parseInt(oct, 8)));
        textos.push(unescaped);
      }
    } catch {
      // Stream não comprimido com FlateDecode (ex.: stream de imagem)
    }
  }
  return textos;
}

function digestDaDpsXml(xml: string): string | undefined {
  return /<DPS[\s\S]*?<DigestValue>([^<]+)<\/DigestValue>/.exec(xml)?.[1];
}

function digestDoArquivoDps(xml: string): string | undefined {
  return /<DigestValue>([^<]+)<\/DigestValue>/.exec(xml)?.[1];
}

async function validarConjuntoLive(): Promise<boolean> {
  const reqFiles = [
    'poc1-ladybug-live-report.json',
    'poc1-cancelamento-nota1-report.json',
    'poc1-ladybug-dps-live.xml',
    'poc1-ladybug-nfse-autorizada-live.xml',
    'poc1-ladybug-dps-substituta-live.xml',
    'poc1-ladybug-nfse-substituta-live.xml',
    'poc1-ladybug-danfse-autorizada-live.pdf',
    'poc1-ladybug-danfse-cancelada-live.pdf',
  ];
  const todosPresentes = reqFiles.every((f) => fs.existsSync(path.join(OUT_DIR, f)));
  if (!todosPresentes) {
    console.log('   [AVISO] Artefatos live da Ladybug não estão todos presentes em out/; pulando checagem live local.');
    return false;
  }

  const report = JSON.parse(fs.readFileSync(path.join(OUT_DIR, 'poc1-ladybug-live-report.json'), 'utf8'));
  const reportNota1 = JSON.parse(fs.readFileSync(path.join(OUT_DIR, 'poc1-cancelamento-nota1-report.json'), 'utf8'));

  const dps2 = fs.readFileSync(path.join(OUT_DIR, 'poc1-ladybug-dps-live.xml'), 'utf8');
  const nfse2 = fs.readFileSync(path.join(OUT_DIR, 'poc1-ladybug-nfse-autorizada-live.xml'), 'utf8');
  const dps3 = fs.readFileSync(path.join(OUT_DIR, 'poc1-ladybug-dps-substituta-live.xml'), 'utf8');
  const nfse3 = fs.readFileSync(path.join(OUT_DIR, 'poc1-ladybug-nfse-substituta-live.xml'), 'utf8');
  const pdf2 = new Uint8Array(fs.readFileSync(path.join(OUT_DIR, 'poc1-ladybug-danfse-autorizada-live.pdf')));
  const pdf3 = new Uint8Array(fs.readFileSync(path.join(OUT_DIR, 'poc1-ladybug-danfse-cancelada-live.pdf')));

  // 1. Consistência de relatórios e chaves
  const chave2 = report.etapas.emissao.chaveAcesso as string;
  const chave3 = report.etapas.substituicao.chaveSubstituta as string;
  const chave1 = reportNota1.chaveCancelada as string;
  assert.equal(report.etapas.emissao.ok, true);
  assert.equal(report.etapas.recuperacaoUnknown.ok, true);
  assert.equal(report.etapas.recuperacaoUnknown.formatoId, '42-sem-prefixo-DPS');
  assert.equal(report.etapas.recuperacaoUnknown.chaveRecuperada, chave2);
  assert.equal(report.etapas.substituicao.chaveSubstituida, chave2);
  assert.equal(report.etapas.substituicao.eventos105102, 1);
  assert.equal(report.etapas.cancelamento.chaveCancelada, chave3);
  assert.equal(report.etapas.cancelamento.eventosConsultados, 1);
  assert.equal(reportNota1.resultado.ok, true);
  assert.equal(reportNota1.resultado.eventosConsultados, 1);

  const info2 = lerChaveNfse(chave2);
  const info3 = lerChaveNfse(chave3);
  const info1 = lerChaveNfse(chave1);
  assert.equal(info2.ambGer, '2');
  assert.equal(info3.ambGer, '2');
  assert.equal(info1.ambGer, '2');
  assert.equal(info2.cMun, report.cMun);
  assert.equal(info2.inscricao, report.emitenteCnpj);
  assert.equal(info3.inscricao, report.emitenteCnpj);
  assert.equal(info1.inscricao, report.emitenteCnpj);

  // 2. Assinaturas XMLDSig e DigestValue da DPS embutida
  const idDps2 = report.etapas.montagem.idDps as string;
  const sigDps2 = await conferirAssinatura(dps2, { id: idDps2, elemento: 'infDPS' });
  const sigDps2Emb = await conferirAssinatura(nfse2, { id: idDps2, elemento: 'infDPS' });
  assert.equal(sigDps2.ok, true);
  assert.equal(sigDps2Emb.ok, true);
  assert.equal(digestDoArquivoDps(dps2), digestDaDpsXml(nfse2));

  const idDps3 = /<infDPS\b[^>]*\bId="([^"]+)"/.exec(dps3)?.[1]!;
  const sigDps3 = await conferirAssinatura(dps3, { id: idDps3, elemento: 'infDPS' });
  const sigDps3Emb = await conferirAssinatura(nfse3, { id: idDps3, elemento: 'infDPS' });
  assert.equal(sigDps3.ok, true);
  assert.equal(sigDps3Emb.ok, true);
  assert.equal(digestDoArquivoDps(dps3), digestDaDpsXml(nfse3));
  assert.match(nfse3, new RegExp(`<chSubstda>${chave2}</chSubstda>`));

  // Assinatura <infNFSe> da SEFIN usa xml-exc-c14n#WithComments (gap conhecido em @sinete/core@0.3.0)
  const sigNfse2 = await conferirAssinatura(nfse2, { id: `NFS${chave2}`, elemento: 'infNFSe' });
  assert.equal(sigNfse2.ok, false);
  assert.equal(sigNfse2.motivo, 'algoritmo-nao-suportado');

  // 3. Conformidade, determinismo e limitações conhecidas do DANFSe PDF
  const doc2 = danfse(nfse2);
  const pdf2Regerado = gerarPdf(doc2);
  assert.equal(Buffer.compare(Buffer.from(pdf2), Buffer.from(pdf2Regerado)), 0, 'PDF da nota 2 deve ser determinístico');

  const textos2 = extrairTextosDoPdf(pdf2);
  assert.ok(textos2.includes('DANFSe v2.0'));
  assert.ok(textos2.includes('NFS-e SEM VALIDADE JURÍDICA'));
  assert.ok(textos2.includes(chave2));
  assert.ok(textos2.includes('NFS-e Gerada'));
  assert.ok(textos2.some((t) => t.includes('R$ 1,00')));
  assert.ok(textos2.some((t) => t.includes('Simples Nacional: 6,00%')));
  // Confere presença do QR Code no layout
  const qr2 = doc2.paginas[0]!.ops.find((o) => o.t === 'qr');
  assert.ok(qr2 !== undefined && qr2.tamanho >= 15.2);

  // Confirma limitações documentadas de @sinete/da@0.4.0 sobre XML 20261124:
  assert.equal(doc2.estatisticas.cortados, 1);
  assert.ok(textos2.some((t) => t.includes('DESTINATÁRIO DA OPERAÇÃO NÃO IDENTIFICADO')), 'Limitação documentada: indDest de 20261124 não lido pelo @sinete/da@0.4.0');

  const textos3 = extrairTextosDoPdf(pdf3);
  assert.ok(textos3.includes(chave3));
  assert.ok(textos3.includes('CANCELADA'), 'DANFSe da nota 3 deve conter marca d\'água CANCELADA');
  assert.ok(textos3.some((t) => t.includes(`NFS-e Subst.: ${chave2}`)), 'DANFSe da nota 3 deve referenciar a nota 2 substituída');
  assert.ok(textos3.includes('101'), 'Limitação documentada: cStat 101 impresso numericamente pelo @sinete/da@0.4.0');

  console.log(
    `   LIVE PASS — Emitente=${maskCnpj(report.emitenteCnpj)} | Notas validadas: #1 (cancelada), #2 (substituída por #3), #3 (cancelada) | Determinismo PDF + assinaturas infDPS + chaves/eventos OK.`,
  );
  return true;
}

async function validarConjuntoSim(): Promise<void> {
  const simReportPath = path.join(OUT_DIR, 'poc1-result-sim.json');
  const simNfsePath = path.join(OUT_DIR, 'poc1-nfse-sim.xml');
  const simPdfAutPath = path.join(OUT_DIR, 'poc1-danfse-autorizada-sim.pdf');
  const simPdfCancPath = path.join(OUT_DIR, 'poc1-danfse-cancelada-sim.pdf');
  if (!fs.existsSync(simReportPath) || !fs.existsSync(simNfsePath)) {
    throw new Error('Artefatos --sim não encontrados. Execute `npm run poc:1:nfse` antes.');
  }
  const simRep = JSON.parse(fs.readFileSync(simReportPath, 'utf8'));
  const simXml = fs.readFileSync(simNfsePath, 'utf8');
  const pdfAut = new Uint8Array(fs.readFileSync(simPdfAutPath));
  const pdfCanc = new Uint8Array(fs.readFileSync(simPdfCancPath));
  const textosAut = extrairTextosDoPdf(pdfAut);
  const textosCanc = extrairTextosDoPdf(pdfCanc);

  assert.ok(textosAut.includes(simRep.chaveAcesso));
  assert.ok(textosAut.includes('NFS-e regular'), 'No leiaute 20260727, @sinete/da exibe FINALIDADE = NFS-e regular');
  assert.ok(textosAut.includes('O DESTINATÁRIO É O PRÓPRIO TOMADOR/ADQUIRENTE DA OPERAÇÃO'));
  assert.ok(textosCanc.includes('CANCELADA'));
  assert.ok(simXml.includes('<IBSCBS>'));
  console.log('   SIM PASS — Artefatos --sim validados (incluindo contraste 20260727 vs 20261124 no DANFSe).');
}

function auditarSegurancaArtifatos(): void {
  const gitignorePath = path.join(POC_ROOT, '.gitignore');
  const gitignore = fs.readFileSync(gitignorePath, 'utf8');
  for (const regra of ['out/', '*.pfx', '*.p12', '*.pem', '*.key']) {
    assert.ok(gitignore.includes(regra), `.gitignore precisa conter '${regra}'`);
  }

  const padroesSecretos = [
    /-----BEGIN (?:RSA |EC |ENCRYPTED )?PRIVATE KEY-----/,
    /POC_PFX_PASSWORD\s*=/,
    /POC_CSC_TOKEN\s*=/,
  ];
  const arquivosOut = fs.existsSync(OUT_DIR) ? fs.readdirSync(OUT_DIR) : [];
  for (const nome of arquivosOut) {
    assert.ok(!/\.(pfx|p12|key|pem)$/i.test(nome), `Arquivo sensível proibido em out/: ${nome}`);
    const full = path.join(OUT_DIR, nome);
    if (fs.statSync(full).isFile() && /\.(json|xml|txt|log)$/i.test(nome)) {
      const txt = fs.readFileSync(full, 'utf8');
      for (const re of padroesSecretos) {
        assert.equal(re.test(txt), false, `Possível segredo encontrado em out/${nome}`);
      }
    }
  }
  console.log(`   SEGURANÇA PASS — ${arquivosOut.length} arquivo(s) em out/ auditados: zero chaves privadas/senhas/PFX; out/ protegido pelo .gitignore.`);
}

async function main() {
  console.log('=== Validação de Documentos Fiscais (PoC 1) e Auditoria de Artefatos ===\n');
  await validarConjuntoSim();
  await validarConjuntoLive();
  auditarSegurancaArtifatos();
  console.log('\nValidação documental e auditoria de segurança concluídas com sucesso!');
}

main().catch((err) => {
  console.error('Falha na validação de artefatos PoC 1:', err);
  process.exit(1);
});
