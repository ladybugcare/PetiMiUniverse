/**
 * Capacidade contratada de usuários/unidades do Hub SaaS.
 * Contagem canônica + assert atômico via RPC (advisory xact lock).
 */
import { supabaseAdmin } from '../../config/supabase.js';
import { PlanEntitlementError } from '../../utils/errors.js';

export type UserCapacitySnapshot = {
  max_users: number | null;
  active_seats: number;
  reserved_seats: number;
  consumed_seats: number;
  available_seats: number | null;
  exceeded: boolean;
};

export type UnitCapacitySnapshot = {
  max_units: number | null;
  used_units: number;
  available_units: number | null;
  exceeded: boolean;
};

function normalizePersonKey(raw: string | null | undefined): string | null {
  const v = String(raw || '')
    .trim()
    .toLowerCase();
  return v || null;
}

function parsePlanLimitError(message: string): { code: string; details: Record<string, unknown> } | null {
  const users = /^PLAN_LIMIT_USERS:(\d+):(\d+):(\d+)/.exec(message);
  if (users) {
    return {
      code: 'PLAN_LIMIT_USERS',
      details: {
        max_users: Number(users[1]),
        consumed_seats: Number(users[2]),
        reserved_seats: Number(users[3]),
      },
    };
  }
  const units = /^PLAN_LIMIT_UNITS:(\d+):(\d+)/.exec(message);
  if (units) {
    return {
      code: 'PLAN_LIMIT_UNITS',
      details: { max_units: Number(units[1]), usage: Number(units[2]) },
    };
  }
  return null;
}

export async function getUserCapacitySnapshot(clinicId: string): Promise<UserCapacitySnapshot> {
  const { data, error } = await supabaseAdmin.rpc('hub_user_capacity_snapshot', {
    p_clinic_id: clinicId,
  });
  if (error) {
    // Fallback se migration ainda não aplicada.
    console.warn('[hubCapacity] hub_user_capacity_snapshot', error.message);
    return {
      max_users: null,
      active_seats: 0,
      reserved_seats: 0,
      consumed_seats: 0,
      available_seats: null,
      exceeded: false,
    };
  }
  const row = (data || {}) as Record<string, unknown>;
  return {
    max_users: row.max_users == null ? null : Number(row.max_users),
    active_seats: Number(row.active_seats || 0),
    reserved_seats: Number(row.reserved_seats || 0),
    consumed_seats: Number(row.consumed_seats || 0),
    available_seats: row.available_seats == null ? null : Number(row.available_seats),
    exceeded: Boolean(row.exceeded),
  };
}

/**
 * Garante vaga para conceder/reativar acesso.
 * Se personKey já consome assento (ativo/reserva), não consome segunda vaga.
 */
export async function assertUserCapacityAvailable(
  clinicId: string,
  personKey?: string | null,
): Promise<UserCapacitySnapshot> {
  const key = normalizePersonKey(personKey);
  const { data, error } = await supabaseAdmin.rpc('hub_assert_user_capacity', {
    p_clinic_id: clinicId,
    p_person_key: key,
  });
  if (error) {
    const parsed = parsePlanLimitError(error.message || '');
    if (parsed?.code === 'PLAN_LIMIT_USERS') {
      const max = Number(parsed.details.max_users);
      const consumed = Number(parsed.details.consumed_seats);
      const reserved = Number(parsed.details.reserved_seats || 0);
      throw new PlanEntitlementError(
        `Seu plano permite até ${max} usuário(s) com acesso ao Hub (${consumed} em uso` +
          (reserved > 0 ? `, incluindo ${reserved} reserva(s)` : '') +
          '). Remova ou desative um acesso antes de conceder outro.',
        'PLAN_LIMIT_USERS',
        {
          max_users: max,
          consumed_seats: consumed,
          reserved_seats: reserved,
          available_seats: Math.max(max - consumed, 0),
          exceeded: consumed > max,
        },
      );
    }
    // Migration ausente: fail-closed se mensagem desconhecida de capacidade.
    if (/hub_assert_user_capacity|function .* does not exist/i.test(error.message || '')) {
      console.warn('[hubCapacity] RPC ausente — usando fallback legado');
      return getUserCapacitySnapshot(clinicId);
    }
    throw error;
  }
  const row = (data || {}) as Record<string, unknown>;
  return {
    max_users: row.max_users == null ? null : Number(row.max_users),
    active_seats: Number(row.active_seats || 0),
    reserved_seats: Number(row.reserved_seats || 0),
    consumed_seats: Number(row.consumed_seats || 0),
    available_seats: row.available_seats == null ? null : Number(row.available_seats),
    exceeded: Boolean(row.exceeded),
  };
}

export async function assertUnitCapacityAvailable(clinicId: string): Promise<UnitCapacitySnapshot> {
  const { data, error } = await supabaseAdmin.rpc('hub_assert_unit_capacity', {
    p_clinic_id: clinicId,
  });
  if (error) {
    const parsed = parsePlanLimitError(error.message || '');
    if (parsed?.code === 'PLAN_LIMIT_UNITS') {
      const max = Number(parsed.details.max_units);
      const usage = Number(parsed.details.usage);
      throw new PlanEntitlementError(
        `Seu plano permite até ${max} unidade(s). Remova ou consolide unidades antes de criar outra.`,
        'PLAN_LIMIT_UNITS',
        { max_units: max, usage, exceeded: usage > max },
      );
    }
    if (/hub_assert_unit_capacity|function .* does not exist/i.test(error.message || '')) {
      console.warn('[hubCapacity] RPC unit ausente — skip assert atômico');
      return {
        max_units: null,
        used_units: 0,
        available_units: null,
        exceeded: false,
      };
    }
    throw error;
  }
  const row = (data || {}) as Record<string, unknown>;
  return {
    max_units: row.max_units == null ? null : Number(row.max_units),
    used_units: Number(row.used_units || 0),
    available_units: row.available_units == null ? null : Number(row.available_units),
    exceeded: Boolean(row.exceeded),
  };
}
