/**
 * Propriedade histórica de cobranças Mercado Pago.
 *
 * A implementação financeira completa fica nas fases A4–A6. Este contrato
 * impede que uma transferência futura de vínculo reescreva o dono das
 * cobranças anteriores.
 */

export type RecebeMpHistoricalChargeRef = {
  intentId: string;
  clinicId: string;
  provider: string;
  providerConfigId: string | null;
  providerConfigVersionId: string | null;
  recordedMpUserId: string | null;
};

export type RecebeMpCurrentBinding = {
  clinicId: string | null;
  mpUserId: string | null;
};

export function resolveRecebeMpHistoricalOwner(input: {
  charge: RecebeMpHistoricalChargeRef;
  currentBinding?: RecebeMpCurrentBinding | null;
}): {
  clinicId: string;
  providerConfigId: string | null;
  providerConfigVersionId: string | null;
  recordedMpUserId: string | null;
  usedCurrentBinding: false;
} {
  if (input.charge.provider !== 'mercadopago') {
    throw Object.assign(new Error('A cobrança histórica não pertence ao Mercado Pago'), {
      status: 409,
      code: 'RECEBE_MP_HISTORY_PROVIDER_MISMATCH',
    });
  }
  return {
    clinicId: input.charge.clinicId,
    providerConfigId: input.charge.providerConfigId,
    providerConfigVersionId: input.charge.providerConfigVersionId,
    recordedMpUserId: input.charge.recordedMpUserId,
    usedCurrentBinding: false,
  };
}

export function currentBindingMustNotOwnHistoricalCharge(input: {
  chargeClinicId: string;
  currentBindingClinicId: string | null;
}): boolean {
  return Boolean(input.currentBindingClinicId) && input.currentBindingClinicId !== input.chargeClinicId;
}

export function historicalRecebeMpProviderActionBlocked(opts: {
  originClinicId: string;
  originHasCredentials: boolean;
  currentBindingClinicId: string | null;
}): { blocked: boolean; reason: string | null } {
  if (opts.originHasCredentials) {
    return { blocked: false, reason: null };
  }
  if (opts.currentBindingClinicId && opts.currentBindingClinicId !== opts.originClinicId) {
    return {
      blocked: true,
      reason:
        'A consulta ou o estorno no provedor da cobrança original fica bloqueado depois da transferência, até a clínica de origem reconectar a mesma conta ou até existir um caminho seguro de credencial histórica.',
    };
  }
  return {
    blocked: true,
    reason:
      'A clínica de origem não tem credencial operacional. Consulta e estorno no provedor ficam bloqueados até reconexão segura da mesma conta.',
  };
}
