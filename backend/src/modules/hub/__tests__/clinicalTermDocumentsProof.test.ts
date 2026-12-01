import { renderClinicalTermBody } from '../clinicalTermTemplateVars';
import {
  buildClinicalTermSnapshot,
  normalizeClinicalTermBody,
} from '../clinicalTermValidation';
import type { ClinicalPartySnapshot } from '../clinicalDocumentValidation';

const parties: ClinicalPartySnapshot = {
  clinic: {
    id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    name: 'Mellow Pet',
    phone: '(11) 99999-0000',
    email: 'mellowpet@outlook.com',
    address: 'Estrada Comodoro 126',
    city: 'Itapecerica da Serra',
    state: 'SP',
  },
  pet: {
    id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    name: 'Ralf',
    species: 'Canina',
    breed: 'Poodle Toy',
    birth_date: null,
  },
  guardian: {
    id: '11111111-1111-4111-8111-111111111111',
    full_name: 'Reginaldo Lima de Oliveira',
    phone: '(11) 99000-1122',
    tax_id: '12345678901',
    id_doc_number: null,
    street: null,
    street_number: null,
    district: null,
    city: null,
    state: null,
    postal_code: null,
  },
  veterinarian: {
    id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
    full_name: 'Diana Paixão',
    crmv: null,
    crmv_uf: null,
    signature_image_url: null,
    stamp_image_url: null,
  },
};

describe('termos — observação e comprovante (contrato)', () => {
  it('notes não entram no PDF (só no Hub)', () => {
    const notes = 'Tutor pediu cópia impressa';
    const snapshot = buildClinicalTermSnapshot({
      templateId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      title: 'Termo avulso',
      category: 'outro',
      bodyTemplate: 'Declaro ciência sobre o {pet}.',
      documentVersion: 1,
      hubEncounterId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      petId: parties.pet.id,
      issuedAt: '2026-12-01T16:00:00.000Z',
      parties,
    });
    expect(snapshot.body_text).toContain('Ralf');
    expect(snapshot.body_text).not.toContain(notes);
    expect(snapshot.body_text).not.toContain('{pet}');
  });

  it('normalizeClinicalTermBody e render preservam corpo sem misturar notes', () => {
    const body = normalizeClinicalTermBody('Linha 1\n\nLinha 2');
    expect(renderClinicalTermBody(body, { pet: 'Mel' })).toBe('Linha 1\n\nLinha 2');
  });

  it('snapshot guarda título/categoria para lista do prontuário', () => {
    const snapshot = buildClinicalTermSnapshot({
      templateId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      title: 'Atestado de óbito',
      category: 'outro',
      bodyTemplate: 'Atesto óbito de {pet}.',
      documentVersion: 2,
      hubEncounterId: null,
      petId: parties.pet.id,
      issuedAt: '2026-12-01T16:00:00.000Z',
      parties,
    });
    expect(snapshot.title).toBe('Atestado de óbito');
    expect(snapshot.category).toBe('outro');
    expect(snapshot.document_version).toBe(2);
  });
});
