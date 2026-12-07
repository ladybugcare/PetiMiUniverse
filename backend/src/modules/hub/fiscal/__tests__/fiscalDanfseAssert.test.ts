import { assertDanfseContent } from '../fiscalDanfseAssert';

describe('assertDanfseContent', () => {
  it('aceita PDF mágico e XML mínimo com chave', () => {
    const accessKey = '35130090000000000000000000000000000000000000';
    const xml = `<NFSe><infNFSe>${'x'.repeat(180)}<chNFSe>${accessKey}</chNFSe></infNFSe></NFSe>`;
    const pdfBytes = Buffer.concat([
      Buffer.from('%PDF-1.4\n'),
      Buffer.alloc(600, 0x20),
    ]);
    const r = assertDanfseContent({ xml, pdfBytes, accessKey });
    expect(r.ok).toBe(true);
    expect(r.hasAccessKeyInXml).toBe(true);
    expect(r.pdfBytes).toBeGreaterThanOrEqual(500);
  });

  it('rejeita bytes sem %PDF', () => {
    const xml = `<NFSe>${'y'.repeat(220)}</NFSe>`;
    expect(() =>
      assertDanfseContent({
        xml,
        pdfBytes: Buffer.from('not-a-pdf'),
        accessKey: null,
      }),
    ).toThrow(/PDF/);
  });
});
