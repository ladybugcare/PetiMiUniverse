/**
 * Imutabilidade de artefatos XML (signed/authorized) e separação de event_xml.
 * Testa a lógica de decisão sem Supabase — espelha saveEphemeralArtifact.
 */

describe('imutabilidade de artefatos fiscais (homologação)', () => {
  function decideImmutableSave(opts: {
    kind: 'signed_xml' | 'authorized_xml' | 'aux_pdf' | 'event_xml';
    existingSha: string | null;
    newSha: string;
  }): 'insert' | 'skip' | 'reject' {
    if (opts.kind === 'signed_xml' || opts.kind === 'authorized_xml') {
      if (opts.existingSha) {
        if (opts.existingSha !== opts.newSha) return 'reject';
        return 'skip';
      }
    }
    return 'insert';
  }

  it('não sobrescreve signed_xml/authorized_xml com mesmo SHA (skip)', () => {
    expect(
      decideImmutableSave({
        kind: 'authorized_xml',
        existingSha: 'abc',
        newSha: 'abc',
      }),
    ).toBe('skip');
    expect(
      decideImmutableSave({
        kind: 'signed_xml',
        existingSha: 'abc',
        newSha: 'abc',
      }),
    ).toBe('skip');
  });

  it('rejeita divergência de SHA em originais (imutabilidade)', () => {
    expect(
      decideImmutableSave({
        kind: 'authorized_xml',
        existingSha: 'abc',
        newSha: 'def',
      }),
    ).toBe('reject');
  });

  it('permite insert de event_xml separado (cancel/subst) mesmo com authorized existente', () => {
    expect(
      decideImmutableSave({
        kind: 'event_xml',
        existingSha: 'abc',
        newSha: 'evt1',
      }),
    ).toBe('insert');
  });

  it('distingue kinds: event_xml não é authorized_xml', () => {
    const kinds = ['signed_xml', 'authorized_xml', 'event_xml', 'aux_pdf'] as const;
    expect(kinds.filter((k) => k === 'event_xml')).toEqual(['event_xml']);
    expect(kinds.includes('authorized_xml')).toBe(true);
  });
});
