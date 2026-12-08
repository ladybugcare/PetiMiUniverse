import { pickClinicPublicLogo } from '../resolveClinicPublicLogo.js';

describe('pickClinicPublicLogo', () => {
  it('prefere logo do perfil público', () => {
    expect(pickClinicPublicLogo(' https://cdn/logo.png ', 'https://cdn/old.png')).toBe(
      'https://cdn/logo.png',
    );
  });

  it('cai no photo_url da clínica', () => {
    expect(pickClinicPublicLogo(null, 'https://cdn/clinic.png')).toBe('https://cdn/clinic.png');
  });

  it('retorna null sem logo', () => {
    expect(pickClinicPublicLogo(null, null)).toBeNull();
    expect(pickClinicPublicLogo('  ', '')).toBeNull();
  });
});
