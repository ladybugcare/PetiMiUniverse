import { decryptRecebeSecret } from './recebeSecrets.js';
import { createSupabaseRecebeMercadoPagoStore } from './recebeMercadoPagoStore.js';
import { createDefaultRecebeMercadoPagoConnectionService } from './recebeMercadoPagoRuntime.js';
import { assertRecebeMercadoPagoChargeEnabled } from './recebeMercadoPagoFeatureFlag.js';

export type RecebeMpChargeCredentials = {
  clinicId: string;
  configId: string;
  configVersionId: string;
  mpUserId: string;
  accessToken: string;
  connectionStatus: string;
  connectionEpoch: number;
};

function fail(message: string, status: number, code: string): never {
  throw Object.assign(new Error(message), { status, code });
}

function assertNoBillingToken(accessToken: string, env: NodeJS.ProcessEnv = process.env) {
  const billing = String(env.MERCADOPAGO_ACCESS_TOKEN || '').trim();
  if (billing && accessToken === billing) {
    fail('O Recebe não usa a credencial do billing SaaS', 500, 'RECEBE_MP_BILLING_FALLBACK_FORBIDDEN');
  }
}

export async function loadRecebeMercadoPagoChargeCredentials(opts: {
  clinicId: string;
  unitId?: string | null;
  purpose: 'create' | 'consult';
  expectedConfigId?: string | null;
  expectedMpUserId?: string | null;
}): Promise<RecebeMpChargeCredentials> {
  if (opts.purpose === 'create') assertRecebeMercadoPagoChargeEnabled();

  const service = createDefaultRecebeMercadoPagoConnectionService();
  await service.refreshIfNeeded(opts.clinicId);

  const store = createSupabaseRecebeMercadoPagoStore();
  const unitConfig = opts.unitId ? await store.getConfig(opts.clinicId, opts.unitId) : null;
  const config = unitConfig || (await store.getConfig(opts.clinicId, null));
  if (!config || !config.current_version_id) {
    fail('Conecte a conta Mercado Pago em Configurações → Petmi Recebe.', 409, 'RECEBE_MP_NOT_CONNECTED');
  }
  if (config.clinic_id !== opts.clinicId) {
    fail('A credencial Mercado Pago não pertence a este estabelecimento', 403, 'RECEBE_MP_CLINIC_ISOLATION');
  }
  if (opts.expectedConfigId && config.id !== opts.expectedConfigId) {
    fail('A cobrança permanece vinculada à configuração original', 409, 'RECEBE_MP_CONFIG_MISMATCH');
  }

  const status = config.connection_status;
  if (opts.purpose === 'create') {
    if (status === 'charges_disabled') {
      fail('As cobranças pelo Mercado Pago estão desativadas neste estabelecimento.', 409, 'RECEBE_MP_CHARGES_DISABLED');
    }
    if (status === 'reconnect_required' || status === 'revoked' || status === 'renewal_required') {
      fail('A conexão com o Mercado Pago precisa ser renovada.', 409, 'RECEBE_MP_RECONNECT_REQUIRED');
    }
    if (status !== 'connected') {
      fail('A conta Mercado Pago não está disponível para novas cobranças.', 409, 'RECEBE_MP_NOT_CONNECTED');
    }
  } else if (status === 'disconnected' || status === 'not_connected') {
    fail('A conta Mercado Pago da cobrança original não está disponível.', 409, 'RECEBE_MP_NOT_CONNECTED');
  }

  const mpUserId = String(config.public_config.mp_user_id || '').trim();
  if (!mpUserId) {
    fail('A conta Mercado Pago conectada não pôde ser identificada.', 409, 'RECEBE_MP_ACCOUNT_MISSING');
  }
  if (opts.expectedMpUserId && mpUserId !== String(opts.expectedMpUserId)) {
    fail('A consulta usa somente a conta da cobrança original.', 409, 'RECEBE_MP_ACCOUNT_MISMATCH');
  }

  const secrets = await store.loadSecrets(opts.clinicId, config.current_version_id);
  const access = secrets.find((item) => item.purpose === 'oauth_access_token');
  if (!access) {
    fail('A conexão com o Mercado Pago precisa ser renovada.', 409, 'RECEBE_MP_CREDENTIAL_MISSING');
  }
  if (access.clinic_id !== opts.clinicId) {
    fail('A credencial Mercado Pago não pertence a este estabelecimento', 403, 'RECEBE_MP_CLINIC_ISOLATION');
  }

  const accessToken = decryptRecebeSecret(access);
  assertNoBillingToken(accessToken);

  return {
    clinicId: opts.clinicId,
    configId: config.id,
    configVersionId: config.current_version_id,
    mpUserId,
    accessToken,
    connectionStatus: status,
    connectionEpoch: config.connection_epoch,
  };
}
