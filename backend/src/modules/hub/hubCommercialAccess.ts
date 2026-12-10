/**
 * Fase 1C/1D — origem do direito de acesso e continuidade operacional.
 * Separado de receita / period_applied / cobrança MP.
 */
import { supabaseAdmin } from '../../config/supabase.js';
import { PlanEntitlementError } from '../../utils/errors.js';

/** Evita ciclo com hubSubscriptionService — espelha o union comercial. */
export type HubCommercialStatus =
  | 'beta'
  | 'trialing'
  | 'active'
  | 'past_due'
  | 'canceled'
  | 'pending_payment'
  | 'suspended';

export type HubAccessMode = 'full' | 'soft_lock' | 'read_history';

export type HubAccessGrantOrigin =
  | 'paid_contract'
  | 'founder_beta'
  | 'trial'
  | 'admin_courtesy'
  | 'special_contract';

/** Restrição comercial fina (além de access_mode). Null = comportamento legado soft_lock. */
export type HubCommercialRestriction = 'continuity_only' | null;

export type ContinuityEntityKind =
  | 'hospitalization'
  | 'clinical_encounter'
  | 'grooming_service'
  | 'boarding_stay'
  | 'transport_trip'
  | 'open_comanda'
  | 'cash_session'
  | 'receivable'
  | 'appointment';

export function resolveAccessGrantOrigin(input: {
  is_beta: boolean;
  status: HubCommercialStatus;
  access_grant_origin?: HubAccessGrantOrigin | null;
  mp_preapproval_id?: string | null;
}): HubAccessGrantOrigin | null {
  if (input.access_grant_origin) return input.access_grant_origin;
  if (input.is_beta || input.status === 'beta') return 'founder_beta';
  if (input.status === 'trialing') return 'trial';
  if (input.status === 'active' && input.mp_preapproval_id) return 'paid_contract';
  if (input.status === 'active') return 'special_contract';
  return null;
}

/** Concessão administrativa ativa (não é receita). */
export function isNonRevenueAccessGrant(origin: HubAccessGrantOrigin | null | undefined): boolean {
  return (
    origin === 'founder_beta' ||
    origin === 'trial' ||
    origin === 'admin_courtesy' ||
    origin === 'special_contract'
  );
}

export function grantExpired(expiresAt: string | null | undefined, now = Date.now()): boolean {
  if (!expiresAt) return false;
  const t = new Date(expiresAt).getTime();
  if (Number.isNaN(t)) return false;
  return now > t;
}

/**
 * access_mode para suspended = soft_lock (continuidade), nunca write-block global.
 * Concessões não-pagas com origem explícita → full (se não expiradas).
 */
export function computeAccessModeFromCommercialState(input: {
  status: HubCommercialStatus;
  is_beta: boolean;
  access_grant_origin?: HubAccessGrantOrigin | null;
  access_grant_expires_at?: string | null;
  current_period_end?: string | null;
  updated_at: string;
  pastDueGraceDays: number;
}): { access_mode: HubAccessMode; commercial_restriction: HubCommercialRestriction } {
  const origin = input.access_grant_origin ?? null;
  const expired = grantExpired(input.access_grant_expires_at);

  // Concessão administrativa / Fundador / trial: full, sem contaminação de receita.
  // suspended comercial ainda aplica continuidade mesmo com grant (ex.: cortesia pausada).
  if (input.status === 'suspended') {
    return { access_mode: 'soft_lock', commercial_restriction: 'continuity_only' };
  }

  if (!expired && (input.is_beta || isNonRevenueAccessGrant(origin))) {
    if (input.status === 'canceled') {
      // Ainda no período pago: full até current_period_end; depois continuidade.
      const periodEnd = input.current_period_end
        ? new Date(input.current_period_end).getTime()
        : NaN;
      if (!Number.isNaN(periodEnd) && Date.now() <= periodEnd) {
        return { access_mode: 'full', commercial_restriction: null };
      }
      return { access_mode: 'read_history', commercial_restriction: 'continuity_only' };
    }
    return { access_mode: 'full', commercial_restriction: null };
  }

  // Trial/cortesia expirados: continuidade + possibilidade de contratação (não full).
  if (expired && (input.status === 'trialing' || origin === 'trial' || origin === 'admin_courtesy')) {
    return { access_mode: 'read_history', commercial_restriction: 'continuity_only' };
  }

  if (input.status === 'beta' || input.status === 'trialing' || input.status === 'active') {
    return { access_mode: 'full', commercial_restriction: null };
  }
  if (input.status === 'pending_payment') {
    return { access_mode: 'soft_lock', commercial_restriction: null };
  }
  if (input.status === 'canceled') {
    const periodEnd = input.current_period_end
      ? new Date(input.current_period_end).getTime()
      : NaN;
    if (!Number.isNaN(periodEnd) && Date.now() <= periodEnd) {
      return { access_mode: 'full', commercial_restriction: null };
    }
    return { access_mode: 'read_history', commercial_restriction: 'continuity_only' };
  }
  if (input.status === 'past_due') {
    const anchor = input.current_period_end || input.updated_at;
    const start = new Date(anchor).getTime();
    if (Number.isNaN(start)) {
      return { access_mode: 'soft_lock', commercial_restriction: 'continuity_only' };
    }
    const graceMs = input.pastDueGraceDays * 24 * 60 * 60 * 1000;
    if (Date.now() <= start + graceMs) {
      // Dentro da graça: acesso full (política comercial MVP). Continuidade só no pós-graça.
      return { access_mode: 'full', commercial_restriction: null };
    }
    return { access_mode: 'read_history', commercial_restriction: 'continuity_only' };
  }
  return { access_mode: 'soft_lock', commercial_restriction: null };
}

export type MutationDecision =
  | 'allow'
  | 'deny_new_or_catalog'
  | 'check_continuity_entity';

/**
 * Continuidade não depende só de suspended.
 * HUB_CONTINUITY_ENFORCE=1 (go-live): sem entidade ativa, bloqueia nova op.
 * Sem a flag: rotas ainda sem vínculo permanecem fail-open (bloqueador de go-live).
 */
export function decideCommercialMutation(input: {
  accessMode: HubAccessMode;
  restriction: HubCommercialRestriction;
  allowSoftLockWrite: boolean;
  hasContinuityBinding: boolean;
  enforceContinuity: boolean;
}): MutationDecision {
  if (input.accessMode === 'full' && input.restriction !== 'continuity_only') return 'allow';
  if (input.restriction === 'continuity_only') {
    if (input.hasContinuityBinding) return 'check_continuity_entity';
    if (!input.allowSoftLockWrite) return 'deny_new_or_catalog';
    if (input.enforceContinuity) return 'deny_new_or_catalog';
    return 'allow';
  }
  if (input.accessMode === 'soft_lock' && input.allowSoftLockWrite) return 'allow';
  return 'deny_new_or_catalog';
}

/** Aviso de encerramento de gratuidade Fundador (30/15/7 dias). Sem cobrança automática. */
export function founderGratisExpiringNotice(gratisUntilIso: string | null | undefined): {
  code: string;
  message: string;
} | null {
  if (!gratisUntilIso) return null;
  const end = new Date(gratisUntilIso).getTime();
  if (Number.isNaN(end)) return null;
  const days = Math.ceil((end - Date.now()) / (24 * 60 * 60 * 1000));
  if (days < 0 || days > 30) return null;
  if (days <= 7) {
    return {
      code: 'founder_gratis_ends_7d',
      message: `A gratuidade de Parceiro Fundador termina em ${days} dia(s). Não há cobrança automática — você pode contratar um plano quando quiser.`,
    };
  }
  if (days <= 15) {
    return {
      code: 'founder_gratis_ends_15d',
      message: `A gratuidade de Parceiro Fundador termina em cerca de ${days} dias. Não há cobrança automática ao encerrar.`,
    };
  }
  return {
    code: 'founder_gratis_ends_30d',
    message: `A gratuidade de Parceiro Fundador termina em cerca de ${days} dias. Não há cobrança automática ao encerrar.`,
  };
}

/** Mensagens UX por estado comercial (sem dados financeiros sensíveis). */
export function subscriptionUserFacingNotice(input: {
  status: HubCommercialStatus;
  access_mode: HubAccessMode;
  founder_program_member?: boolean;
  beta_free_until?: string | null;
  current_period_end?: string | null;
  renewal_disabled?: boolean;
}): { code: string; message: string } | null {
  if (input.founder_program_member && input.status !== 'canceled') {
    const gratis = founderGratisExpiringNotice(input.beta_free_until);
    if (gratis) return gratis;
  }
  switch (input.status) {
    case 'pending_payment':
      return {
        code: 'payment_pending',
        message: 'A mensalidade ainda não foi autorizada. Você pode regularizar em Assinatura.',
      };
    case 'past_due':
      return {
        code: input.access_mode === 'read_history' ? 'renewal_failed_locked' : 'renewal_grace',
        message:
          input.access_mode === 'read_history'
            ? 'Falha na renovação: acesso limitado à consulta. Regularize o pagamento.'
            : 'Renovação em atraso. Período de tolerância ativo com acesso completo — regularize para evitar restrições.',
      };
    case 'trialing':
      return {
        code: input.access_mode === 'read_history' ? 'trial_expired' : 'trial_active',
        message:
          input.access_mode === 'read_history'
            ? 'O período de avaliação terminou. Você pode consultar o histórico e contratar um plano para voltar a operar.'
            : 'Período de avaliação ativo. Contrate um plano quando quiser — a cobrança só começa após o fim do trial.',
      };
    case 'suspended':
      return {
        code: 'commercial_suspended',
        message:
          'Assinatura suspensa comercialmente. Conclua operações em andamento e regularize em Assinatura.',
      };
    case 'canceled': {
      const end = input.current_period_end ? new Date(input.current_period_end).getTime() : NaN;
      if (!Number.isNaN(end) && Date.now() <= end) {
        return {
          code: 'cancel_at_period_end',
          message:
            'Assinatura em encerramento: renovação automática desativada. O acesso e os benefícios contratados seguem até o fim da vigência já paga — sem próxima cobrança.',
        };
      }
      return {
        code: 'canceled',
        message:
          'Assinatura encerrada. Histórico e continuidade operacional preservados — você pode contratar novamente quando quiser.',
      };
    }
    default:
      return null;
  }
}

/**
 * Verifica se uma entidade operacional está ativa no tenant (continuidade).
 * Não usa allowlist de path; exige vínculo real.
 */
export async function assertContinuityEntity(input: {
  clinicId: string;
  kind: ContinuityEntityKind;
  entityId: string;
}): Promise<void> {
  const id = String(input.entityId || '').trim();
  if (!id) {
    throw new PlanEntitlementError(
      'Continuidade operacional exige o identificador da operação em andamento.',
      'CONTINUITY_ENTITY_REQUIRED',
      { kind: input.kind },
    );
  }

  const checks: Record<ContinuityEntityKind, () => Promise<boolean>> = {
    hospitalization: async () => {
      const { data } = await supabaseAdmin
        .from('hub_hospitalizations')
        .select('id, status')
        .eq('id', id)
        .eq('clinic_id', input.clinicId)
        .maybeSingle();
      const st = String(data?.status || '').toLowerCase();
      return Boolean(data && !['discharged', 'canceled', 'cancelled'].includes(st));
    },
    clinical_encounter: async () => {
      const { data } = await supabaseAdmin
        .from('hub_encounters')
        .select('id, status')
        .eq('id', id)
        .eq('clinic_id', input.clinicId)
        .maybeSingle();
      const st = String(data?.status || '').toLowerCase();
      return Boolean(data && !['closed', 'canceled', 'cancelled'].includes(st));
    },
    grooming_service: async () => {
      const { data } = await supabaseAdmin
        .from('hub_grooming_sessions')
        .select('id, status')
        .eq('id', id)
        .eq('clinic_id', input.clinicId)
        .maybeSingle();
      const st = String(data?.status || '').toLowerCase();
      return Boolean(data && !['completed', 'canceled', 'cancelled', 'delivered', 'no_show'].includes(st));
    },
    boarding_stay: async () => {
      const { data } = await supabaseAdmin
        .from('hub_boarding_reservations')
        .select('id, status')
        .eq('id', id)
        .eq('clinic_id', input.clinicId)
        .maybeSingle();
      const st = String(data?.status || '').toLowerCase();
      return Boolean(
        data && !['checked_out', 'canceled', 'cancelled', 'no_show', 'completed'].includes(st),
      );
    },
    transport_trip: async () => {
      const { data } = await supabaseAdmin
        .from('hub_pickup_routes')
        .select('id, status')
        .eq('id', id)
        .eq('clinic_id', input.clinicId)
        .maybeSingle();
      const st = String(data?.status || '').toLowerCase();
      return Boolean(data && !['completed', 'canceled', 'cancelled'].includes(st));
    },
    open_comanda: async () => {
      const { data } = await supabaseAdmin
        .from('hub_comandas')
        .select('id, status')
        .eq('id', id)
        .eq('clinic_id', input.clinicId)
        .maybeSingle();
      const st = String(data?.status || '').toLowerCase();
      return Boolean(data && ['open', 'partial'].includes(st));
    },
    cash_session: async () => {
      const { data } = await supabaseAdmin
        .from('hub_cash_sessions')
        .select('id, status')
        .eq('id', id)
        .eq('clinic_id', input.clinicId)
        .maybeSingle();
      const st = String(data?.status || '').toLowerCase();
      return Boolean(data && st === 'open');
    },
    receivable: async () => {
      const { data } = await supabaseAdmin
        .from('hub_receivables')
        .select('id, status')
        .eq('id', id)
        .eq('clinic_id', input.clinicId)
        .maybeSingle();
      const st = String(data?.status || '').toLowerCase();
      return Boolean(data && !['void', 'canceled', 'cancelled'].includes(st));
    },
    appointment: async () => {
      const { data } = await supabaseAdmin
        .from('hub_appointments')
        .select('id, status')
        .eq('id', id)
        .eq('clinic_id', input.clinicId)
        .maybeSingle();
      const st = String(data?.status || '').toLowerCase();
      // Permite cancel/comunicação de slots futuros ainda não concluídos.
      return Boolean(data && !['completed', 'canceled', 'cancelled', 'no_show'].includes(st));
    },
  };

  let ok = false;
  try {
    ok = await checks[input.kind]();
  } catch {
    ok = false;
  }
  if (!ok) {
    throw new PlanEntitlementError(
      'Esta ação não está vinculada a uma operação ativa. Durante a suspensão comercial só é permitido concluir o que já estava em andamento.',
      'CONTINUITY_ENTITY_INACTIVE',
      { kind: input.kind, entity_id: id },
    );
  }
}
