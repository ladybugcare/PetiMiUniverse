jest.mock('../../../../config/supabase', () => ({
  supabaseAdmin: { from: jest.fn() },
  supabase: { from: jest.fn() },
}));

import {
  clearClinicalDraftsForTests,
  createClinicalContext,
  getBoundDraft,
  listOpenDrafts,
  purgeDraft,
  saveDraftOperations,
} from '../clinicalDraftStore';

describe('clinical draft isolation', () => {
  beforeEach(() => {
    clearClinicalDraftsForTests();
    process.env.PETMI_CLINICAL_DRAFTS_DB = 'false';
  });

  it('duas conversas na mesma conexão não compartilham rascunho', async () => {
    const thor = await createClinicalContext({
      connectionId: 'conn',
      userId: 'u',
      clinicId: 'c',
      unitId: 'un',
      encounterId: 'enc-thor',
      petId: 'pet-thor',
      clinicalRevision: 1,
    });
    const nina = await createClinicalContext({
      connectionId: 'conn',
      userId: 'u',
      clinicId: 'c',
      unitId: 'un',
      encounterId: 'enc-nina',
      petId: 'pet-nina',
      clinicalRevision: 0,
    });
    await saveDraftOperations({
      draft: thor.draft,
      context: thor.context,
      operations: [{ op: 'append', path: 'anamnesis.history', value: 'vômitos' }],
      expectedDraftRevision: 0,
    });

    const ninaBound = await getBoundDraft({
      connectionId: 'conn',
      userId: 'u',
      clinicId: 'c',
      unitId: 'un',
      contextId: nina.context.id,
    });
    expect(ninaBound.ok).toBe(true);
    if (ninaBound.ok) expect(ninaBound.draft.operations).toEqual([]);

    const cross = await getBoundDraft({
      connectionId: 'outra',
      userId: 'u',
      clinicId: 'c',
      unitId: 'un',
      contextId: thor.context.id,
    });
    expect(cross.ok).toBe(false);

    const missing = await getBoundDraft({
      connectionId: 'conn',
      userId: 'u',
      clinicId: 'c',
      unitId: 'un',
    });
    expect(missing.ok).toBe(false);

    const listed = await listOpenDrafts({
      connectionId: 'conn',
      userId: 'u',
      clinicId: 'c',
      unitId: 'un',
    });
    expect(listed).toHaveLength(2);
  });

  it('rascunho expirado é purgado e deixa de ser recuperável', async () => {
    const created = await createClinicalContext({
      connectionId: 'conn',
      userId: 'u',
      clinicId: 'c',
      unitId: 'un',
      encounterId: 'enc',
      petId: 'pet',
      clinicalRevision: 0,
    });
    created.draft.expiresAt = new Date(Date.now() - 1000).toISOString();
    created.context.expiresAt = created.draft.expiresAt;
    const expired = await getBoundDraft({
      connectionId: 'conn',
      userId: 'u',
      clinicId: 'c',
      unitId: 'un',
      draftId: created.draft.id,
    });
    expect(expired.ok).toBe(false);
    await purgeDraft(created.draft.id);
    const listed = await listOpenDrafts({
      connectionId: 'conn',
      userId: 'u',
      clinicId: 'c',
      unitId: 'un',
    });
    expect(listed.find((d) => d.id === created.draft.id)).toBeUndefined();
  });
});
