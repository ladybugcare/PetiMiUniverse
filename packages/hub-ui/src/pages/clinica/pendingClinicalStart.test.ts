import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  clearPendingClinicalStart,
  consumePendingClinicalStartForPet,
  pendingStartResumePath,
  readPendingClinicalStart,
  savePendingClinicalStart,
} from './pendingClinicalStart';

function installMemoryStorage() {
  const store = new Map<string, string>();
  const memory = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
  };
  Object.defineProperty(globalThis, 'sessionStorage', { value: memory, configurable: true });
}

describe('pendingClinicalStart', () => {
  beforeEach(() => {
    installMemoryStorage();
  });

  afterEach(() => {
    clearPendingClinicalStart();
  });

  it('guarda e consome a intenção de iniciar depois', () => {
    savePendingClinicalStart({
      clinicId: 'clinic-1',
      petId: 'pet-1',
      returnTo: '/hub/clinica',
      appointmentId: 'appt-9',
    });
    expect(readPendingClinicalStart()?.appointmentId).toBe('appt-9');
    const consumed = consumePendingClinicalStartForPet('clinic-1', 'pet-1');
    expect(consumed?.returnTo).toBe('/hub/clinica');
    expect(readPendingClinicalStart()).toBeNull();
  });

  it('não consome se o pet for outro', () => {
    savePendingClinicalStart({
      clinicId: 'clinic-1',
      petId: 'pet-1',
      returnTo: '/hub/clinica',
    });
    expect(consumePendingClinicalStartForPet('clinic-1', 'pet-2')).toBeNull();
    expect(readPendingClinicalStart()?.petId).toBe('pet-1');
  });

  it('monta o caminho de retomada', () => {
    expect(
      pendingStartResumePath({
        clinicId: 'c',
        petId: 'p',
        returnTo: '/hub/clinica',
        appointmentId: 'appt-1',
      }),
    ).toBe('/hub/clinica?start_appointment_id=appt-1');
    expect(
      pendingStartResumePath({
        clinicId: 'c',
        petId: 'p',
        returnTo: '/hub/clinica/prontuarios?petId=p',
      }),
    ).toBe('/hub/clinica/prontuarios?petId=p&resume_start=1');
  });
});
