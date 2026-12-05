import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  assertDpsDigestMatch,
  extractDpsDigestValue,
  prepareNfseXmlForDanfseReader,
  assertDanfsePdfCompliance,
} from './danfseCompat.js';

const NS = 'http://www.sped.fazenda.gov.br/nfse';
const DS = 'http://www.w3.org/2000/09/xmldsig#';

function sampleAuthorizedNfse(opts?: {
  digest?: string;
  finNFSe?: string;
  indDest?: string;
  snLong?: boolean;
}): string {
  const digest = opts?.digest ?? 'YWJjZGVmZ2hpamtsbW5vcA==';
  const fin = opts?.finNFSe ?? '0';
  const ind = opts?.indDest ?? '0';
  const snLabel = opts?.snLong
    ? 'Optante - Microempresa ou Empresa de Pequeno Porte (ME/EPP)'
    : 'Optante ME/EPP';
  return `<?xml version="1.0" encoding="UTF-8"?>
<NFSe xmlns="${NS}">
  <infNFSe>
    <cStat>100</cStat>
    <xMotivo>NFS-e Gerada</xMotivo>
    <DPS>
      <infDPS Id="DPS123">
        <tpAmb>2</tpAmb>
        <finNFSe>${fin}</finNFSe>
        <indDest>${ind}</indDest>
        <opSimpNac>3</opSimpNac>
        <xDescServ>Servico ${snLabel}</xDescServ>
      </infDPS>
      <Signature xmlns="${DS}">
        <SignedInfo>
          <Reference>
            <DigestValue>${digest}</DigestValue>
          </Reference>
        </SignedInfo>
      </Signature>
    </DPS>
  </infNFSe>
</NFSe>`;
}

describe('danfseCompat XMLDSig / prepare', () => {
  it('extrai DigestValue da DPS embutida', () => {
    const xml = sampleAuthorizedNfse({ digest: 'ZGlnZXN0MQ==' });
    assert.equal(extractDpsDigestValue(xml), 'ZGlnZXN0MQ==');
  });

  it('assertDpsDigestMatch aceita digests iguais e rejeita divergência', () => {
    const a = sampleAuthorizedNfse({ digest: 'c2FtZQ==' });
    const b = sampleAuthorizedNfse({ digest: 'c2FtZQ==' });
    assert.equal(assertDpsDigestMatch({ signedDpsXml: a, authorizedNfseXml: b }).digest, 'c2FtZQ==');

    const c = sampleAuthorizedNfse({ digest: 'ZGlmZg==' });
    assert.throws(
      () => assertDpsDigestMatch({ signedDpsXml: a, authorizedNfseXml: c }),
      /diverge/,
    );
  });

  it('prepareNfseXmlForDanfseReader injeta finNFSe/indDest em IBSCBS stub e encurta SN', () => {
    const src = sampleAuthorizedNfse({ finNFSe: '0', indDest: '1', snLong: true });
    const prepared = prepareNfseXmlForDanfseReader(src);
    assert.equal(prepared.finNFSe, '0');
    assert.equal(prepared.indDest, '1');
    assert.ok(prepared.mutations.includes('inject_stub_IBSCBS'));
    assert.ok(prepared.mutations.includes('shorten_sn_regime_label'));
    assert.ok(prepared.xmlForPdf.includes('<IBSCBS>'));
    assert.ok(prepared.xmlForPdf.includes('<finNFSe>0</finNFSe>'));
    assert.ok(prepared.xmlForPdf.includes('<indDest>1</indDest>'));
    assert.ok(prepared.xmlForPdf.includes('Optante ME/EPP (SN)'));
    // Artefato de entrada permanece intacto (função não muta a string original em place)
    assert.ok(src.includes('Optante - Microempresa ou Empresa de Pequeno Porte (ME/EPP)'));
    assert.ok(!src.includes('<IBSCBS>'));
  });

  it('assertDanfsePdfCompliance exige PDF válido e tamanho mínimo', () => {
    assert.throws(
      () => assertDanfsePdfCompliance({ pdfBytes: Buffer.from('not-pdf') }),
      /PDF válido/,
    );
    const underMin = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(600, 0x20)]);
    assert.throws(
      () => assertDanfsePdfCompliance({ pdfBytes: underMin, minQrHintBytes: 8_000 }),
      /truncamento/,
    );
    const ok = Buffer.concat([Buffer.from('%PDF-1.4\nDANFSe CANCELADA'), Buffer.alloc(5_000, 0x20)]);
    const r = assertDanfsePdfCompliance({
      pdfBytes: ok,
      expectCancelledWatermark: true,
      minQrHintBytes: 4_000,
    });
    assert.equal(r.ok, true);
    assert.equal(r.hasCancelHint, true);
  });
});
