import { buildStoreZip } from '../fiscalHomologZip';

describe('buildStoreZip', () => {
  it('gera ZIP com assinatura local file header', () => {
    const zip = buildStoreZip([
      { name: 'manifest.json', data: Buffer.from('{"ok":true}', 'utf8') },
      { name: 'docs/a/meta.json', data: Buffer.from('{}', 'utf8') },
    ]);
    expect(zip.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))).toBe(true);
    expect(zip.length).toBeGreaterThan(40);
  });
});
