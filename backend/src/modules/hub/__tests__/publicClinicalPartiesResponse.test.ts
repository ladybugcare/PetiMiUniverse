import { mapClinicalPartiesForPublic } from '../publicClinicalPartiesResponse';
import type { ClinicalPartySnapshot } from '../clinicalDocumentValidation';

const parties: ClinicalPartySnapshot = {
  clinic: {
    id: 'c1',
    name: 'Clínica Pet',
    phone: '11999990000',
    email: 'contato@clinica.example',
    address: 'Rua A',
    city: 'São Paulo',
    state: 'SP',
  },
  pet: { id: 'p1', name: 'Mel', species: 'Canino', breed: 'SRD' },
  guardian: { id: 'g1', full_name: 'Ana Silva' },
  veterinarian: {
    id: 'v1',
    full_name: 'Dr. Pedro',
    crmv: '12345',
    crmv_uf: 'SP',
    signature_image_url: null,
    stamp_image_url: null,
  },
};

describe('publicClinicalPartiesResponse', () => {
  it('omite logo quando o snapshot antigo não tem photo_url', () => {
    const payload = mapClinicalPartiesForPublic(parties);
    expect(payload.clinic.photo_url).toBeNull();
  });

  it('expõe photo_url do snapshot na resposta pública', () => {
    const payload = mapClinicalPartiesForPublic({
      ...parties,
      clinic: { ...parties.clinic, photo_url: 'https://cdn.example/clinics/logo.png' },
    });
    expect(payload.clinic.photo_url).toBe('https://cdn.example/clinics/logo.png');
  });
});
