import type { RecebeMpConnectionStatus, RecebeMpPublicConnection } from './recebeMercadoPagoStore.js';

export const RECEBE_MP_ACCOUNT_IN_USE_MESSAGE =
  'Esta conta Mercado Pago já está vinculada a outro estabelecimento no PetMi.';

export const RECEBE_MP_ACCOUNT_IN_USE_CODE = 'RECEBE_MP_ACCOUNT_IN_USE';

export function normalizeRecebeMpUserId(value: unknown): string | null {
  const normalized = String(value ?? '').trim();
  return normalized ? normalized : null;
}

/**
 * O vínculo ocupa a conta enquanto houver `mp_user_id` e a conexão não tiver
 * sido desconectada de forma definitiva. A lista de estados ocupantes não basta:
 * `authorization_in_progress` e `not_connected` podem conservar o identificador
 * durante reconexão ou falha de callback.
 */
export function recebeMpAccountOccupiesBinding(opts: {
  connectionStatus: RecebeMpConnectionStatus | string | null | undefined;
  publicConfig?: RecebeMpPublicConnection | null;
  unitId?: string | null;
}): boolean {
  if (opts.unitId) return false;
  if (!normalizeRecebeMpUserId(opts.publicConfig?.mp_user_id)) return false;
  return opts.connectionStatus !== 'disconnected';
}

export function recebeMpAccountInUseError(): Error & { status: number; code: string } {
  return Object.assign(new Error(RECEBE_MP_ACCOUNT_IN_USE_MESSAGE), {
    status: 409,
    code: RECEBE_MP_ACCOUNT_IN_USE_CODE,
  });
}
