import { describe, expect, it } from 'vitest';
import {
  assertOnboardingTermsAccepted,
  HUB_TERMS_OF_SERVICE_VERSION,
} from '../hubTermsOfService.js';

describe('assertOnboardingTermsAccepted', () => {
  it('aceita trial + termos na versão publicada', () => {
    expect(() =>
      assertOnboardingTermsAccepted({
        trial_terms_accepted: true,
        terms_of_service_accepted: true,
        terms_of_service_version: HUB_TERMS_OF_SERVICE_VERSION,
      }),
    ).not.toThrow();
  });

  it('rejeita sem aceite do trial', () => {
    expect(() =>
      assertOnboardingTermsAccepted({
        trial_terms_accepted: false,
        terms_of_service_accepted: true,
        terms_of_service_version: HUB_TERMS_OF_SERVICE_VERSION,
      }),
    ).toThrow(/período gratuito/i);
  });

  it('rejeita sem aceite dos Termos', () => {
    expect(() =>
      assertOnboardingTermsAccepted({
        trial_terms_accepted: true,
        terms_of_service_accepted: false,
        terms_of_service_version: HUB_TERMS_OF_SERVICE_VERSION,
      }),
    ).toThrow(/Termos de Serviço/i);
  });

  it('rejeita versão divergente', () => {
    expect(() =>
      assertOnboardingTermsAccepted({
        trial_terms_accepted: true,
        terms_of_service_accepted: true,
        terms_of_service_version: '0.9',
      }),
    ).toThrow(/versão/i);
  });
});
