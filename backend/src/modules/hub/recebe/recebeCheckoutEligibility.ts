import { isRecebeFeatureEnabled } from './recebeFeatureFlag.js';
import { getRecebeGrant, isRecebeGrantActiveForCreate } from './recebeEntitlements.js';
import { getClinicInfinitePayConfig, getClinicProviderConfig } from './recebeConfigService.js';
import {
  isRecebeMercadoPagoCheckoutEnabled,
  isRecebeMercadoPagoFeatureEnabled,
  isRecebeMercadoPagoFinancialPipelineReady,
} from './recebeMercadoPagoFeatureFlag.js';
import { createSupabaseRecebeMercadoPagoStore } from './recebeMercadoPagoStore.js';
import type { TutorPaymentProviderId } from './providers/types.js';

export type RecebeCheckoutProviderEligibility = {
  id: TutorPaymentProviderId;
  name: string;
  eligible: boolean;
  configured: boolean;
  status: string;
  reason:
    | null
    | 'flag_disabled'
    | 'entitlement'
    | 'not_configured'
    | 'disconnected'
    | 'reconnect_required'
    | 'charges_disabled'
    | 'credential_expired'
    | 'unavailable';
  message: string | null;
};

export type RecebeCheckoutEligibility = {
  eligible_providers: TutorPaymentProviderId[];
  providers: RecebeCheckoutProviderEligibility[];
};

function mpReason(status: string): RecebeCheckoutProviderEligibility['reason'] {
  if (status === 'charges_disabled') return 'charges_disabled';
  if (status === 'reconnect_required' || status === 'renewal_required' || status === 'revoked') {
    return 'reconnect_required';
  }
  if (status === 'disconnected' || status === 'not_connected') return 'disconnected';
  if (status === 'verification_required' || status === 'authorization_in_progress') return 'unavailable';
  return 'unavailable';
}

function mpMessage(reason: RecebeCheckoutProviderEligibility['reason']): string | null {
  switch (reason) {
    case 'flag_disabled':
      return 'O Mercado Pago não está disponível para cobrança neste ambiente.';
    case 'disconnected':
      return 'Conecte a conta Mercado Pago em Configurações → Petmi Recebe.';
    case 'reconnect_required':
    case 'credential_expired':
      return 'A conexão com o Mercado Pago precisa ser renovada.';
    case 'charges_disabled':
      return 'As cobranças pelo Mercado Pago estão desativadas neste estabelecimento.';
    case 'entitlement':
      return 'Ative o Petmi Recebe e use uma conta com permissão de cobrança antes de gerar links.';
    case 'not_configured':
      return 'Configure um provedor em Configurações → Petmi Recebe antes de gerar links.';
    case 'unavailable':
      return 'O Mercado Pago não está disponível para novas cobranças.';
    default:
      return null;
  }
}

export async function evaluateRecebeCheckoutEligibility(opts: {
  clinicId: string;
  unitId?: string | null;
  grantAlreadyAsserted?: boolean;
  canCreate?: boolean;
}): Promise<RecebeCheckoutEligibility> {
  const featureEnabled = isRecebeFeatureEnabled();
  const canCreate = opts.canCreate !== false;
  const grantActive =
    canCreate &&
    featureEnabled &&
    (opts.grantAlreadyAsserted === true ||
      isRecebeGrantActiveForCreate(await getRecebeGrant(opts.clinicId)));

  const infinitePay = await getClinicInfinitePayConfig(opts.clinicId, opts.unitId);
  const infinitePayReady = infinitePay?.status === 'ready' && Boolean(infinitePay.current_version_id);
  const infinitePayEligible = grantActive && infinitePayReady;

  const mpFlag = isRecebeMercadoPagoFeatureEnabled();
  const mpCheckout = isRecebeMercadoPagoCheckoutEnabled();
  const mpConfig =
    (await getClinicProviderConfig(opts.clinicId, 'mercadopago', opts.unitId)) ||
    (await createSupabaseRecebeMercadoPagoStore().getConfig(opts.clinicId, null));
  const mpStatus = String(mpConfig?.connection_status || 'not_connected');
  let mpHasCredentials = false;
  if (mpConfig?.current_version_id) {
    const secrets = await createSupabaseRecebeMercadoPagoStore().loadSecrets(
      opts.clinicId,
      String(mpConfig.current_version_id),
    );
    mpHasCredentials =
      secrets.some((item) => item.purpose === 'oauth_access_token') &&
      secrets.some((item) => item.purpose === 'oauth_refresh_token') &&
      secrets.every((item) => item.clinic_id === opts.clinicId);
  }

  let mpEligible = false;
  let mpEligibilityReason: RecebeCheckoutProviderEligibility['reason'] = null;
  if (!grantActive) mpEligibilityReason = 'entitlement';
  else if (!mpFlag) mpEligibilityReason = 'flag_disabled';
  else if (!mpCheckout || !isRecebeMercadoPagoFinancialPipelineReady()) mpEligibilityReason = 'unavailable';
  else if (!mpConfig || mpStatus !== 'connected') mpEligibilityReason = mpReason(mpStatus);
  else if (!mpHasCredentials) mpEligibilityReason = 'credential_expired';
  else mpEligible = true;

  const providers: RecebeCheckoutProviderEligibility[] = [
    {
      id: 'infinitepay',
      name: 'InfinitePay',
      eligible: infinitePayEligible,
      configured: Boolean(infinitePayReady),
      status: String(infinitePay?.status || 'incomplete'),
      reason: infinitePayEligible ? null : !grantActive ? 'entitlement' : 'not_configured',
      message: infinitePayEligible
        ? null
        : 'Configure a InfinitePay em Configurações → Petmi Recebe antes de gerar links',
    },
    {
      id: 'mercadopago',
      name: 'Mercado Pago',
      eligible: mpEligible,
      configured: mpStatus === 'connected' || mpStatus === 'charges_disabled',
      status: mpStatus,
      reason: mpEligible ? null : mpEligibilityReason,
      message: mpEligible ? null : mpMessage(mpEligibilityReason),
    },
  ];

  return {
    eligible_providers: providers.filter((item) => item.eligible).map((item) => item.id),
    providers,
  };
}

export function pickAutomaticCheckoutProvider(
  eligibility: RecebeCheckoutEligibility,
  requested?: TutorPaymentProviderId | null,
): TutorPaymentProviderId {
  const eligible = eligibility.eligible_providers;
  if (requested) {
    const match = eligibility.providers.find((item) => item.id === requested);
    if (!match?.eligible) {
      throw Object.assign(new Error(match?.message || 'Este provedor não está disponível para cobrança'), {
        status: requested === 'mercadopago' && match?.reason === 'flag_disabled' ? 403 : 409,
        code:
          requested === 'mercadopago' && match?.reason === 'flag_disabled'
            ? 'RECEBE_MERCADOPAGO_DISABLED'
            : 'RECEBE_PROVIDER_UNAVAILABLE',
      });
    }
    return requested;
  }
  if (eligible.length === 1) return eligible[0]!;
  if (eligible.length === 0) {
    throw Object.assign(
      new Error('Nenhum provedor de link está disponível. A cobrança manual continua disponível.'),
      { status: 409, code: 'RECEBE_NO_CHECKOUT_PROVIDER' },
    );
  }
  throw Object.assign(new Error('Escolha o provedor para gerar o link ao tutor'), {
    status: 409,
    code: 'RECEBE_PROVIDER_REQUIRED',
  });
}
