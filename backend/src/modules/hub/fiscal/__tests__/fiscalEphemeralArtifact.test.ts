import { createHash } from 'node:crypto';

describe('artefato efêmero inline (homologação)', () => {
  const INLINE_B64_PREFIX = 'ephemeral:inline-b64:';

  function decodeInlineArtifactPath(storagePath: string): Buffer | null {
    if (!storagePath.startsWith(INLINE_B64_PREFIX)) return null;
    return Buffer.from(storagePath.slice(INLINE_B64_PREFIX.length), 'base64');
  }

  it('round-trip XML → storage_path → bytes', () => {
    const xml = '<?xml version="1.0"?><NFSe><inf>teste</inf></NFSe>';
    const b64 = Buffer.from(xml, 'utf8').toString('base64');
    const path = `${INLINE_B64_PREFIX}${b64}`;
    const decoded = decodeInlineArtifactPath(path);
    expect(decoded).not.toBeNull();
    expect(decoded!.toString('utf8')).toBe(xml);
    expect(createHash('sha256').update(decoded!).digest('hex')).toBe(
      createHash('sha256').update(xml, 'utf8').digest('hex'),
    );
  });

  it('recusa path sem prefixo inline', () => {
    expect(decodeInlineArtifactPath('hub-fiscal-documents/abc.xml')).toBeNull();
    expect(decodeInlineArtifactPath('ephemeral:base64:authorized_xml')).toBeNull();
  });
});

describe('bloqueio de PFX dentro do monorepo', () => {
  const original = process.env.HUB_FISCAL_HOMOLOG_PFX_PATH;

  afterEach(() => {
    if (original === undefined) delete process.env.HUB_FISCAL_HOMOLOG_PFX_PATH;
    else process.env.HUB_FISCAL_HOMOLOG_PFX_PATH = original;
  });

  it('exige HUB_FISCAL_HOMOLOG_PFX_PATH ou POC_PFX_PATH', async () => {
    delete process.env.HUB_FISCAL_HOMOLOG_PFX_PATH;
    delete process.env.POC_PFX_PATH;
    jest.resetModules();
    const { requireHomologPfxPathOutsideRepo } = await import('../fiscalEphemeralA1');
    expect(() => requireHomologPfxPathOutsideRepo()).toThrow(/PFX_PATH/);
  });

  it('bloqueia path dentro do repositório', async () => {
    const path = await import('node:path');
    delete process.env.POC_PFX_PATH;
    // backend/cwd → monorepo root; path dentro do repo deve ser recusado antes do existsSync.
    process.env.HUB_FISCAL_HOMOLOG_PFX_PATH = path.resolve(
      process.cwd(),
      '..',
      'secrets-must-not-exist.pfx',
    );
    jest.resetModules();
    const { requireHomologPfxPathOutsideRepo } = await import('../fiscalEphemeralA1');
    expect(() => requireHomologPfxPathOutsideRepo()).toThrow(/BLOQUEIO/);
  });
});
