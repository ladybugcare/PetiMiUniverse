/**
 * Versão publicada dos Termos de Serviço do PetMi Hub.
 * Deve espelhar `HUB_TERMS_VERSION` em apps/hub-web/src/content/hubTermsOfService.ts.
 */
export const HUB_TERMS_OF_SERVICE_VERSION = '1.0';

export type OnboardingTermsAcceptanceInput = {
  trial_terms_accepted?: boolean;
  terms_of_service_accepted?: boolean;
  terms_of_service_version?: string | null;
};

export function assertOnboardingTermsAccepted(input: OnboardingTermsAcceptanceInput): void {
  if (input.trial_terms_accepted !== true) {
    throw new Error('É necessário aceitar o período gratuito de 30 dias para continuar.');
  }
  if (input.terms_of_service_accepted !== true) {
    throw new Error('É necessário aceitar os Termos de Serviço do PetMi Hub para continuar.');
  }
  const version = String(input.terms_of_service_version || '').trim();
  if (version !== HUB_TERMS_OF_SERVICE_VERSION) {
    throw new Error(
      `Versão dos Termos inválida ou desatualizada. Atualize a página e aceite a versão ${HUB_TERMS_OF_SERVICE_VERSION}.`,
    );
  }
}

export function buildTermsAcceptanceGrantFields(input: {
  version: string;
  acceptedAt: string;
  acceptedByUserId: string;
}): Record<string, unknown> {
  return {
    trial_terms_accepted: true,
    terms_of_service_accepted: true,
    terms_of_service_version: input.version,
    terms_of_service_accepted_at: input.acceptedAt,
    terms_of_service_accepted_by_user_id: input.acceptedByUserId,
  };
}
