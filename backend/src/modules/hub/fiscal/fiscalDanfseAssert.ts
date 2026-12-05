/** Asserts leves de conteúdo DANFSe / XML fonte (sem fork do @sinete/da). */
export function assertDanfseContent(opts: {
  xml: string;
  pdfBytes: Buffer;
  accessKey?: string | null;
}): { ok: true; pdfBytes: number; hasAccessKeyInXml: boolean } {
  if (!opts.xml.includes('<') || opts.xml.length < 200) {
    throw new Error('XML autorizado inválido ou truncado para DANFSe.');
  }
  if (opts.pdfBytes.length < 500 || opts.pdfBytes.subarray(0, 4).toString('utf8') !== '%PDF') {
    throw new Error('DANFSe gerado não parece um PDF válido.');
  }
  const hasAccessKeyInXml = Boolean(
    opts.accessKey && opts.xml.includes(opts.accessKey.replace(/\s+/g, '')),
  );
  return { ok: true, pdfBytes: opts.pdfBytes.length, hasAccessKeyInXml };
}
