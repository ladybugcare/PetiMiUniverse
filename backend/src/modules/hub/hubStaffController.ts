import type { Request, Response } from 'express';
import { z } from 'zod';
import { supabaseAdmin } from '../../config/supabase';
import { checkPermission } from '../../middleware/authMiddleware';
import { createAuditLog, extractRequestMetadata } from '../../utils/auditLog';
import { generateInvitationToken, sendInvitationEmail } from '../../utils/emailService';
import { getRoleDisplayName, type Role } from '../../utils/permissions';
import { sanitizeOperationalAreas } from '../../utils/operationalAreas';
import { createNotification } from '../../controllers/notificationsController';
import {
  buildInvitationShareMessage,
  buildInvitationUrl,
} from './hubInvitationUtils';
import {
  syncStaffHubAccessLink,
  syncOperationalAreasToClinicUser,
  revokeStaffHubAccess,
  type StaffLinkSyncResult,
} from './hubStaffLinkUtils';
import {
  normalizeStaffSpecialtiesForStorage,
  sanitizeStaffSpecialtiesInput,
  STAFF_SPECIALTIES_MAX_ITEMS,
} from './hubStaffSpecialties';
import { PlanEntitlementError, ValidationError } from '../../utils/errors.js';
import { assertCanInviteUser } from './hubEntitlements.js';
import { assertStaffPatchAllowedByAccessMode } from './hubStaffPatchAccess.js';

const uuidStr = z.string().uuid();

const STAFF_PRIVILEGE_FIELDS = [
  'hub_access_role',
  'has_hub_access',
  'hub_access_email',
  'operational_areas',
] as const;

function bodyTouchesStaffPrivileges(body: Record<string, unknown>): boolean {
  return STAFF_PRIVILEGE_FIELDS.some((key) => body[key] !== undefined);
}

async function requireStaffRolesAssign(
  req: Request,
  clinicId: string,
): Promise<{ ok: true } | { ok: false; status: 401 | 403; error: string }> {
  const userId = req.user?.id;
  if (!userId) return { ok: false, status: 401, error: 'Não autenticado' };
  const allowed = await checkPermission(userId, clinicId, 'hub.staff.roles.assign');
  if (!allowed) {
    return {
      ok: false,
      status: 403,
      error: 'Apenas administradores da clínica podem alterar papéis e permissões de acesso.',
    };
  }
  return { ok: true };
}

const STAFF_SELECT =
  'id, clinic_id, full_name, display_name, photo_url, signature_image_url, stamp_image_url, phone, whatsapp_phone, email, birth_date, job_title, professional_kind, specialties, crmv, crmv_uf, internal_notes, active, affiliation, has_hub_access, hub_access_email, hub_access_role, operational_areas, accepts_appointments, available_days, work_hours, break_minutes, default_unit_id, agenda_color, clinic_user_id, created_at, updated_at, deleted_at';

const professionalKindSchema = z.enum([
  'vet',
  'groomer',
  'bather',
  'reception',
  'driver',
  'caretaker',
  'assistant',
  'other',
]);

const affiliationSchema = z.enum(['internal', 'guest']);

const hubAccessRoleSchema = z.enum([
  'CADMIN',
  'CMANAGER',
  'CASSISTANT',
  'CVET_INTERNAL',
  'CGROOMER',
  'CFINANCE',
  'CSTAFF',
]);

const optionalTrim = (max: number) =>
  z
    .union([z.string(), z.null(), z.undefined()])
    .transform((v) => (v === undefined || v === null ? undefined : String(v).trim()))
    .transform((v) => (v === '' ? null : v))
    .refine((v) => v === null || v === undefined || v.length <= max, { message: 'Texto muito longo' });

/** ISO `YYYY-MM-DD` ou vazio / null (opcional). */
const optionalBirthDate = z
  .union([z.string(), z.null(), z.undefined()])
  .optional()
  .transform((v) => {
    if (v === undefined || v === null) return undefined;
    const s = String(v).trim();
    return s === '' ? null : s;
  })
  .refine((v) => v === undefined || v === null || /^\d{4}-\d{2}-\d{2}$/.test(v), {
    message: 'Data de nascimento inválida (AAAA-MM-DD)',
  });

const staffSpecialtiesSchema = z
  .union([z.array(z.string()), z.null(), z.undefined()])
  .optional()
  .transform((v) => {
    if (v === undefined) return undefined;
    if (v === null) return [];
    return sanitizeStaffSpecialtiesInput(v);
  })
  .refine((v) => v === undefined || v.length <= STAFF_SPECIALTIES_MAX_ITEMS, {
    message: `Máximo de ${STAFF_SPECIALTIES_MAX_ITEMS} especialidades`,
  });

const operationalAreasSchema = z
  .union([z.array(z.string()), z.null(), z.undefined()])
  .optional()
  .transform((v) => (v === undefined ? undefined : sanitizeOperationalAreas(v ?? [])));

const createStaffSchema = z
  .object({
    clinic_id: uuidStr,
    full_name: z.string().trim().min(1, 'Nome completo é obrigatório').max(200),
    display_name: optionalTrim(200).optional(),
    photo_url: optionalTrim(2000).optional(),
    signature_image_url: optionalTrim(2000).optional(),
    stamp_image_url: optionalTrim(2000).optional(),
    phone: optionalTrim(64).optional(),
    whatsapp_phone: optionalTrim(64).optional(),
    email: z.union([z.string().email().max(254), z.literal(''), z.null()]).optional().nullable(),
    birth_date: optionalBirthDate,
    job_title: z.string().trim().min(1, 'Função/cargo é obrigatório').max(200),
    professional_kind: professionalKindSchema,
    specialties: staffSpecialtiesSchema,
    crmv: optionalTrim(64).optional(),
    crmv_uf: optionalTrim(4).optional(),
    internal_notes: optionalTrim(8000).optional(),
    active: z.boolean().optional(),
    affiliation: affiliationSchema.optional(),
    has_hub_access: z.boolean().optional(),
    hub_access_email: z.union([z.string().email().max(254), z.literal(''), z.null()]).optional().nullable(),
    hub_access_role: hubAccessRoleSchema.optional().nullable(),
    operational_areas: operationalAreasSchema,
    accepts_appointments: z.boolean().optional(),
    available_days: z.unknown().optional().nullable(),
    work_hours: z.unknown().optional().nullable(),
    break_minutes: z.coerce.number().int().min(0).max(24 * 60).optional().nullable(),
    default_unit_id: uuidStr.optional().nullable(),
    agenda_color: optionalTrim(16).optional(),
    service_type_ids: z.array(uuidStr).optional(),
  })
  .strict();

const patchStaffSchema = createStaffSchema.partial().required({ clinic_id: true });

async function assertStaffInClinic(clinicId: string, staffId: string) {
  const { data, error } = await supabaseAdmin
    .from('hub_staff_members')
    .select('id, clinic_id, deleted_at, clinic_user_id, hub_access_role, has_hub_access, hub_access_email, email, active')
    .eq('id', staffId)
    .maybeSingle();
  if (error || !data || data.clinic_id !== clinicId || data.deleted_at) return null;
  return data;
}

/** IDs únicos presentes em `hub_service_types` desta clínica, ativos (`deleted_at` nulo). */
async function fetchActiveServiceTypeIdsForClinic(clinicId: string, ids: string[]): Promise<string[]> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (unique.length === 0) return [];
  const { data, error } = await supabaseAdmin
    .from('hub_service_types')
    .select('id')
    .eq('clinic_id', clinicId)
    .is('deleted_at', null)
    .in('id', unique);
  if (error || !data) return [];
  const allowed = new Set(data.map((r) => r.id as string));
  return unique.filter((id) => allowed.has(id));
}

async function applyStaffHubAccessLink(
  staffId: string,
  clinicId: string,
  row: {
    has_hub_access?: boolean | null;
    hub_access_email?: string | null;
    hub_access_role?: string | null;
    operational_areas?: string[] | null;
  },
): Promise<StaffLinkSyncResult | null> {
  const hasHubAccess = Boolean(row.has_hub_access);
  const hubAccessEmail = (row.hub_access_email as string | null)?.trim() || null;
  return syncStaffHubAccessLink({
    staffId,
    clinicId,
    hasHubAccess,
    hubAccessEmail,
    hubAccessRole: (row.hub_access_role as string | null) ?? null,
    operationalAreas: sanitizeOperationalAreas(row.operational_areas ?? []),
  });
}

async function replaceStaffServiceTypes(staffId: string, clinicId: string, serviceTypeIds: string[]) {
  await supabaseAdmin.from('hub_staff_service_types').delete().eq('staff_id', staffId);
  const valid = await fetchActiveServiceTypeIdsForClinic(clinicId, serviceTypeIds);
  if (valid.length === 0) return;
  const rows = valid.map((service_type_id) => ({ staff_id: staffId, service_type_id }));
  const { error } = await supabaseAdmin.from('hub_staff_service_types').insert(rows);
  if (error) throw error;
}

type StaffRow = Record<string, unknown>;

async function enrichStaffRows(clinicId: string, rows: StaffRow[]) {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id as string);
  const { data: links } = await supabaseAdmin
    .from('hub_staff_service_types')
    .select('staff_id, service_type_id')
    .in('staff_id', ids);
  const typeIds = [...new Set((links ?? []).map((l) => l.service_type_id as string))];
  let typeMap = new Map<string, { id: string; name: string; code: string }>();
  if (typeIds.length > 0) {
    const { data: types } = await supabaseAdmin
      .from('hub_service_types')
      .select('id, name, code')
      .eq('clinic_id', clinicId)
      .in('id', typeIds);
    for (const t of types ?? []) {
      typeMap.set(t.id as string, { id: t.id as string, name: t.name as string, code: t.code as string });
    }
  }
  const byStaff = new Map<string, { id: string; name: string; code: string }[]>();
  for (const l of links ?? []) {
    const sid = l.staff_id as string;
    const tid = l.service_type_id as string;
    const t = typeMap.get(tid);
    if (!t) continue;
    const arr = byStaff.get(sid) ?? [];
    arr.push(t);
    byStaff.set(sid, arr);
  }
  const unitIds = [...new Set(rows.map((r) => r.default_unit_id).filter(Boolean) as string[])];
  let unitNameById = new Map<string, string>();
  if (unitIds.length > 0) {
    const { data: units } = await supabaseAdmin.from('units').select('id, name').eq('clinic_id', clinicId).in('id', unitIds);
    for (const u of units ?? []) unitNameById.set(u.id as string, (u.name as string) || '');
  }
  return rows.map((r) => {
    const id = r.id as string;
    const services = byStaff.get(id) ?? [];
    const uid = r.default_unit_id as string | null;
    return {
      ...r,
      service_types: services,
      services_summary: services.map((s) => s.name).join(', ') || null,
      default_unit_name: uid ? unitNameById.get(uid) ?? null : null,
      /** Reservado: quando existir API de agenda no Hub, substituir por contagem real. */
      next_appointments_count: 0,
    };
  });
}

export const listHubStaff = async (req: Request, res: Response) => {
  try {
    const parsed = uuidStr.safeParse(req.query.clinic_id);
    if (!parsed.success) return res.status(400).json({ error: 'clinic_id inválido' });
    const clinic_id = parsed.data;
    const q = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const activeOnly = req.query.active_only === 'true' || req.query.active_only === '1';

    let query = supabaseAdmin
      .from('hub_staff_members')
      .select(STAFF_SELECT)
      .eq('clinic_id', clinic_id)
      .is('deleted_at', null)
      .order('full_name', { ascending: true });

    if (activeOnly) query = query.eq('active', true);
    if (q) {
      const esc = q.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
      query = query.or(
        `full_name.ilike.%${esc}%,display_name.ilike.%${esc}%,job_title.ilike.%${esc}%,email.ilike.%${esc}%,hub_access_email.ilike.%${esc}%`
      );
    }

    const { data, error } = await query;
    if (error) {
      console.error('[hub_staff] list', error);
      return res.status(500).json({ error: 'Erro ao listar equipe' });
    }
    const rows = (data ?? []) as StaffRow[];
    const staff = await enrichStaffRows(clinic_id, rows);
    return res.json({
      staff,
      /** Regra produto: apenas `active` entram em filtros de novos atendimentos (agenda futura). */
      meta: {
        next_appointments_placeholder: true,
        inactive_hidden_from_new_scheduling: true,
      },
    });
  } catch (e) {
    console.error('[hub_staff] list', e);
    return res.status(500).json({ error: 'Erro interno' });
  }
};

export const getHubStaff = async (req: Request, res: Response) => {
  try {
    const idParsed = uuidStr.safeParse(req.params.id);
    const clinicParsed = uuidStr.safeParse(req.query.clinic_id);
    if (!idParsed.success || !clinicParsed.success) {
      return res.status(400).json({ error: 'id ou clinic_id inválido' });
    }
    const { data, error } = await supabaseAdmin
      .from('hub_staff_members')
      .select(STAFF_SELECT)
      .eq('id', idParsed.data)
      .eq('clinic_id', clinicParsed.data)
      .is('deleted_at', null)
      .maybeSingle();
    if (error || !data) return res.status(404).json({ error: 'Profissional não encontrado' });
    const [enriched] = await enrichStaffRows(clinicParsed.data, [data as StaffRow]);
    return res.json({ staff: enriched });
  } catch (e) {
    console.error('[hub_staff] get', e);
    return res.status(500).json({ error: 'Erro interno' });
  }
};

export const createHubStaff = async (req: Request, res: Response) => {
  try {
    const body = createStaffSchema.safeParse(req.body);
    if (!body.success) return res.status(400).json({ error: 'Dados inválidos', details: body.error.flatten() });
    const d = body.data;
    if (bodyTouchesStaffPrivileges(d as Record<string, unknown>)) {
      const gate = await requireStaffRolesAssign(req, d.clinic_id);
      if (!gate.ok) return res.status(gate.status).json({ error: gate.error });
    }
    const emailNorm = d.email === '' || d.email === undefined ? null : d.email;
    const hubEmailNorm =
      d.hub_access_email === '' || d.hub_access_email === undefined ? null : d.hub_access_email;
    if (d.default_unit_id) {
      const { data: u } = await supabaseAdmin.from('units').select('id, clinic_id').eq('id', d.default_unit_id).maybeSingle();
      if (!u || u.clinic_id !== d.clinic_id) return res.status(400).json({ error: 'Unidade inválida para esta clínica' });
    }
    const serviceIds = d.service_type_ids ?? [];
    const serviceIdsUnique = [...new Set(serviceIds.filter(Boolean))];
    const validNew = await fetchActiveServiceTypeIdsForClinic(d.clinic_id, serviceIdsUnique);
    if (serviceIdsUnique.length > 0 && validNew.length === 0) {
      return res.status(400).json({
        error: 'Nenhum dos tipos de serviço indicados está ativo nesta clínica (podem estar arquivados).',
      });
    }
    const specialties =
      d.specialties === undefined ? [] : await normalizeStaffSpecialtiesForStorage(d.specialties);
    if (d.has_hub_access) {
      try {
        await assertCanInviteUser(
          d.clinic_id,
          hubEmailNorm || emailNorm || null,
        );
      } catch (e) {
        if (e instanceof PlanEntitlementError) {
          return res.status(403).json({ error: e.message, code: e.code, details: e.details });
        }
        throw e;
      }
    }

    const insertRow = {
      clinic_id: d.clinic_id,
      full_name: d.full_name,
      display_name: d.display_name ?? null,
      photo_url: d.photo_url ?? null,
      signature_image_url: d.signature_image_url ?? null,
      stamp_image_url: d.stamp_image_url ?? null,
      phone: d.phone ?? null,
      whatsapp_phone: d.whatsapp_phone ?? null,
      email: emailNorm,
      birth_date: d.birth_date ?? null,
      job_title: d.job_title,
      professional_kind: d.professional_kind,
      specialties,
      crmv: d.crmv ?? null,
      crmv_uf: d.crmv_uf ?? null,
      internal_notes: d.internal_notes ?? null,
      active: d.active ?? true,
      affiliation: d.affiliation ?? 'internal',
      has_hub_access: d.has_hub_access ?? false,
      hub_access_email: hubEmailNorm,
      hub_access_role: d.hub_access_role ?? null,
      operational_areas: d.operational_areas ?? [],
      accepts_appointments: d.accepts_appointments ?? false,
      available_days: d.available_days ?? null,
      work_hours: d.work_hours ?? null,
      break_minutes: d.break_minutes ?? null,
      default_unit_id: d.default_unit_id ?? null,
      agenda_color: d.agenda_color ?? null,
    };
    const { data: created, error } = await supabaseAdmin.from('hub_staff_members').insert([insertRow]).select(STAFF_SELECT).single();
    if (error || !created) {
      console.error('[hub_staff] create', error);
      return res.status(500).json({ error: error?.message || 'Erro ao criar profissional' });
    }
    await replaceStaffServiceTypes(created.id as string, d.clinic_id, validNew);
    const link = await applyStaffHubAccessLink(created.id as string, d.clinic_id, {
      has_hub_access: d.has_hub_access ?? false,
      hub_access_email: hubEmailNorm,
      hub_access_role: d.hub_access_role ?? null,
      operational_areas: d.operational_areas ?? [],
    });
    const { data: fresh } = await supabaseAdmin
      .from('hub_staff_members')
      .select(STAFF_SELECT)
      .eq('id', created.id as string)
      .single();
    const [enriched] = await enrichStaffRows(d.clinic_id, [(fresh ?? created) as StaffRow]);
    return res.status(201).json({ staff: enriched, link });
  } catch (e) {
    console.error('[hub_staff] create', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

export const patchHubStaff = async (req: Request, res: Response) => {
  try {
    const idParsed = uuidStr.safeParse(req.params.id);
    const body = patchStaffSchema.safeParse(req.body);
    if (!idParsed.success || !body.success) {
      return res.status(400).json({ error: 'Dados inválidos', details: body.error?.flatten?.() });
    }
    const clinic_id = body.data.clinic_id;
    if (!clinic_id) return res.status(400).json({ error: 'clinic_id é obrigatório no corpo' });
    const staff = await assertStaffInClinic(clinic_id, idParsed.data);
    if (!staff) return res.status(404).json({ error: 'Profissional não encontrado' });

    const d = body.data;

    if (bodyTouchesStaffPrivileges(d as Record<string, unknown>)) {
      const gate = await requireStaffRolesAssign(req, clinic_id);
      if (!gate.ok) return res.status(gate.status).json({ error: gate.error });
    }

    try {
      await assertStaffPatchAllowedByAccessMode(clinic_id, d as Record<string, unknown>);
    } catch (e) {
      if (e instanceof ValidationError) {
        return res.status(400).json({ error: e.message, code: e.code, details: e.details });
      }
      if (e instanceof PlanEntitlementError) {
        return res.status(403).json({ error: e.message, code: e.code, details: e.details });
      }
      throw e;
    }

    {
      const nextHasAccess =
        d.has_hub_access !== undefined ? Boolean(d.has_hub_access) : Boolean(staff.has_hub_access);
      const enablingHubAccess = nextHasAccess && !Boolean(staff.has_hub_access);
      const changingHubEmail = nextHasAccess && d.hub_access_email !== undefined;
      if (enablingHubAccess || changingHubEmail) {
        const personKey =
          (d.hub_access_email !== undefined
            ? d.hub_access_email === ''
              ? null
              : String(d.hub_access_email)
            : ((staff.hub_access_email as string | null) || null)) ||
          ((staff.email as string | null) || null) ||
          `staff:${idParsed.data}`;
        try {
          await assertCanInviteUser(clinic_id, personKey);
        } catch (e) {
          if (e instanceof PlanEntitlementError) {
            return res.status(403).json({ error: e.message, code: e.code, details: e.details });
          }
          throw e;
        }
      }
    }

    // Auto-lockout: só bloqueia se o próprio CADMIN for se rebaixar / tirar o acesso Hub
    // e não existir outro administrador ativo na clínica. Salvar o mesmo perfil,
    // áreas operacionais ou demais dados continua liberado.
    {
      const currentRole = String((staff.hub_access_role as string | null) ?? '')
        .trim()
        .toUpperCase();
      const nextRole =
        d.hub_access_role !== undefined
          ? String(d.hub_access_role ?? '')
              .trim()
              .toUpperCase()
          : currentRole;
      const nextActive = d.active !== undefined ? Boolean(d.active) : Boolean(staff.active !== false);
      const nextHasAccess =
        d.active === false
          ? false
          : d.has_hub_access !== undefined
            ? Boolean(d.has_hub_access)
            : Boolean(staff.has_hub_access);
      const losesAdmin =
        currentRole === 'CADMIN' &&
        (nextHasAccess === false || nextRole !== 'CADMIN' || nextActive === false);

      if (losesAdmin && staff.clinic_user_id) {
        const requestingUserId = (req as { user?: { id?: string } }).user?.id;
        if (requestingUserId) {
          const { data: selfCU } = await supabaseAdmin
            .from('clinic_users')
            .select('id')
            .eq('user_id', requestingUserId)
            .eq('clinic_id', clinic_id)
            .maybeSingle();
          if (selfCU?.id === staff.clinic_user_id) {
            const { count: otherAdmins, error: otherAdminsErr } = await supabaseAdmin
              .from('hub_staff_members')
              .select('id', { count: 'exact', head: true })
              .eq('clinic_id', clinic_id)
              .eq('hub_access_role', 'CADMIN')
              .eq('has_hub_access', true)
              .eq('active', true)
              .is('deleted_at', null)
              .neq('id', idParsed.data);
            if (otherAdminsErr) {
              console.error('[hub_staff] patch other-admins count', otherAdminsErr);
              return res.status(500).json({ error: 'Erro ao validar administradores da clínica' });
            }
            if ((otherAdmins ?? 0) < 1) {
              return res.status(403).json({
                error:
                  'Você é o único administrador da clínica. Promova outra pessoa a Admin antes de rebaixar ou remover o seu próprio acesso.',
              });
            }
          }
        }
      }
    }
    const patch: Record<string, unknown> = {};
    if (d.full_name !== undefined) patch.full_name = d.full_name;
    if (d.display_name !== undefined) patch.display_name = d.display_name;
    if (d.photo_url !== undefined) patch.photo_url = d.photo_url;
    if (d.signature_image_url !== undefined) patch.signature_image_url = d.signature_image_url;
    if (d.stamp_image_url !== undefined) patch.stamp_image_url = d.stamp_image_url;
    if (d.phone !== undefined) patch.phone = d.phone;
    if (d.whatsapp_phone !== undefined) patch.whatsapp_phone = d.whatsapp_phone;
    if (d.email !== undefined) patch.email = d.email === '' ? null : d.email;
    if (d.birth_date !== undefined) patch.birth_date = d.birth_date;
    if (d.job_title !== undefined) patch.job_title = d.job_title;
    if (d.professional_kind !== undefined) patch.professional_kind = d.professional_kind;
    if (d.specialties !== undefined) {
      patch.specialties = await normalizeStaffSpecialtiesForStorage(d.specialties);
    }
    if (d.crmv !== undefined) patch.crmv = d.crmv;
    if (d.crmv_uf !== undefined) patch.crmv_uf = d.crmv_uf;
    if (d.internal_notes !== undefined) patch.internal_notes = d.internal_notes;
    if (d.active !== undefined) patch.active = d.active;
    if (d.affiliation !== undefined) patch.affiliation = d.affiliation;
    // Inativar profissional remove o acesso Hub (membership + flag).
    if (d.active === false) {
      patch.has_hub_access = false;
    } else if (d.has_hub_access !== undefined) {
      patch.has_hub_access = d.has_hub_access;
    }
    if (d.hub_access_email !== undefined) patch.hub_access_email = d.hub_access_email === '' ? null : d.hub_access_email;
    if (d.hub_access_role !== undefined) patch.hub_access_role = d.hub_access_role;
    if (d.operational_areas !== undefined) patch.operational_areas = d.operational_areas;
    if (d.accepts_appointments !== undefined) patch.accepts_appointments = d.accepts_appointments;
    if (d.available_days !== undefined) patch.available_days = d.available_days;
    if (d.work_hours !== undefined) patch.work_hours = d.work_hours;
    if (d.break_minutes !== undefined) patch.break_minutes = d.break_minutes;
    if (d.default_unit_id !== undefined) {
      if (d.default_unit_id) {
        const { data: u } = await supabaseAdmin.from('units').select('id, clinic_id').eq('id', d.default_unit_id).maybeSingle();
        if (!u || u.clinic_id !== clinic_id) return res.status(400).json({ error: 'Unidade inválida' });
      }
      patch.default_unit_id = d.default_unit_id;
    }
    if (d.agenda_color !== undefined) patch.agenda_color = d.agenda_color;

    if (Object.keys(patch).length > 0) {
      const { data: updated, error } = await supabaseAdmin
        .from('hub_staff_members')
        .update(patch)
        .eq('id', idParsed.data)
        .eq('clinic_id', clinic_id)
        .select(STAFF_SELECT)
        .single();
      if (error || !updated) {
        console.error('[hub_staff] patch', error);
        return res.status(500).json({ error: error?.message || 'Erro ao atualizar' });
      }
    }
    if (d.service_type_ids !== undefined) {
      await replaceStaffServiceTypes(idParsed.data, clinic_id, d.service_type_ids);
    }
    const { data: fresh } = await supabaseAdmin
      .from('hub_staff_members')
      .select(STAFF_SELECT)
      .eq('id', idParsed.data)
      .eq('clinic_id', clinic_id)
      .single();
    if (!fresh) return res.status(404).json({ error: 'Profissional não encontrado' });

    const inactivating = d.active === false;
    const hubAccessTouched =
      inactivating ||
      d.has_hub_access !== undefined ||
      d.hub_access_email !== undefined ||
      d.hub_access_role !== undefined ||
      d.operational_areas !== undefined;
    let link: StaffLinkSyncResult | null = null;
    if (inactivating || (d.has_hub_access !== undefined && !Boolean(d.has_hub_access))) {
      link = await revokeStaffHubAccess({
        staffId: idParsed.data,
        clinicId: clinic_id,
        clinicUserId: (staff.clinic_user_id as string | null) || (fresh.clinic_user_id as string | null),
        hubAccessEmail:
          (fresh.hub_access_email as string | null) ||
          (fresh.email as string | null) ||
          (staff.hub_access_email as string | null) ||
          null,
      });
    } else if (hubAccessTouched) {
      link = await applyStaffHubAccessLink(idParsed.data, clinic_id, {
        has_hub_access: fresh.has_hub_access as boolean,
        hub_access_email: fresh.hub_access_email as string | null,
        hub_access_role: fresh.hub_access_role as string | null,
        operational_areas: (fresh.operational_areas as string[] | null) ?? [],
      });
    }

    if (d.operational_areas !== undefined && fresh.clinic_user_id) {
      await syncOperationalAreasToClinicUser(
        fresh.clinic_user_id as string,
        (fresh.operational_areas as string[] | null) ?? [],
      );
    }

    const { data: linkedFresh } = await supabaseAdmin
      .from('hub_staff_members')
      .select(STAFF_SELECT)
      .eq('id', idParsed.data)
      .eq('clinic_id', clinic_id)
      .single();
    const [enriched] = await enrichStaffRows(clinic_id, [(linkedFresh ?? fresh) as StaffRow]);
    return res.json({ staff: enriched, link });
  } catch (e) {
    console.error('[hub_staff] patch', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

const inviteStaffBodySchema = z.object({ clinic_id: uuidStr }).strict();
const linkStaffBodySchema = z.object({ clinic_id: uuidStr }).strict();

type InvitationRow = {
  id: string;
  email: string;
  clinic_id: string;
  unit_id: string;
  role: string;
  token: string;
  expires_at: string;
  status: string;
  staff_member_id?: string | null;
};

async function expireStalePendingInvitations(opts: {
  clinic_id: string;
  email?: string | null;
  staff_member_id?: string | null;
  unit_id?: string | null;
}): Promise<void> {
  const nowIso = new Date().toISOString();
  const base = () =>
    supabaseAdmin
      .from('user_invitations')
      .update({ status: 'expired' })
      .eq('clinic_id', opts.clinic_id)
      .eq('status', 'pending')
      .lt('expires_at', nowIso);

  if (opts.staff_member_id) {
    await base().eq('staff_member_id', opts.staff_member_id);
  }
  if (opts.email) {
    let q = base().ilike('email', opts.email.trim());
    if (opts.unit_id) q = q.eq('unit_id', opts.unit_id);
    await q;
  }
}

async function findValidPendingInvitation(opts: {
  clinic_id: string;
  staff_member_id: string;
  email?: string | null;
  unit_id?: string | null;
}): Promise<InvitationRow | null> {
  const nowIso = new Date().toISOString();

  const { data: byStaff } = await supabaseAdmin
    .from('user_invitations')
    .select('id, email, clinic_id, unit_id, role, token, expires_at, status, staff_member_id')
    .eq('clinic_id', opts.clinic_id)
    .eq('staff_member_id', opts.staff_member_id)
    .eq('status', 'pending')
    .gte('expires_at', nowIso)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (byStaff) return byStaff as InvitationRow;

  const email = opts.email?.trim();
  const unitId = opts.unit_id;
  if (!email || !unitId) return null;

  const { data: byEmail } = await supabaseAdmin
    .from('user_invitations')
    .select('id, email, clinic_id, unit_id, role, token, expires_at, status, staff_member_id')
    .eq('clinic_id', opts.clinic_id)
    .eq('unit_id', unitId)
    .ilike('email', email)
    .eq('status', 'pending')
    .gte('expires_at', nowIso)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  return (byEmail as InvitationRow | null) ?? null;
}

async function buildInviteSharePayload(
  invitation: InvitationRow,
  inviteeName?: string | null,
): Promise<{ invitation_url: string; share_message: string }> {
  const invitation_url = buildInvitationUrl(invitation.token);
  const [{ data: clinic }, { data: unit }] = await Promise.all([
    supabaseAdmin.from('clinics').select('name').eq('id', invitation.clinic_id).maybeSingle(),
    supabaseAdmin.from('units').select('name').eq('id', invitation.unit_id).maybeSingle(),
  ]);
  const share_message = buildInvitationShareMessage({
    clinicName: (clinic?.name as string) || 'sua clínica',
    unitName: (unit?.name as string) || 'unidade',
    role: invitation.role,
    invitationUrl: invitation_url,
    inviteeName,
  });
  return { invitation_url, share_message };
}

/** GET /api/hub/staff/:id/pending-invite?clinic_id= — reabre link válido ou indica expirado. */
export const getHubStaffPendingInvite = async (req: Request, res: Response) => {
  try {
    const idParsed = uuidStr.safeParse(req.params.id);
    const clinicParsed = uuidStr.safeParse(req.query.clinic_id);
    if (!idParsed.success || !clinicParsed.success) {
      return res.status(400).json({ error: 'Parâmetros inválidos' });
    }
    const clinic_id = clinicParsed.data;
    const staffId = idParsed.data;
    const userId = req.user!.id;

    const canStaff = await checkPermission(userId, clinic_id, 'hub.staff.invite');
    const canUserInvite = await checkPermission(userId, clinic_id, 'user.invite');
    if (!canStaff || !canUserInvite) {
      return res.status(403).json({ error: 'Sem permissão para ver convites' });
    }

    const { data: row, error: loadErr } = await supabaseAdmin
      .from('hub_staff_members')
      .select(STAFF_SELECT)
      .eq('id', staffId)
      .eq('clinic_id', clinic_id)
      .is('deleted_at', null)
      .maybeSingle();
    if (loadErr || !row) return res.status(404).json({ error: 'Profissional não encontrado' });

    const email = (row.hub_access_email as string | null)?.trim() || '';
    const unit_id = (row.default_unit_id as string | null) || null;

    await expireStalePendingInvitations({
      clinic_id,
      staff_member_id: staffId,
      email: email || null,
      unit_id,
    });

    // Busca por staff_member_id primeiro — não depende de e-mail/unidade no form atual.
    const pendingByStaff = await findValidPendingInvitation({
      clinic_id,
      staff_member_id: staffId,
      email: email || null,
      unit_id,
    });
    if (pendingByStaff) {
      const share = await buildInviteSharePayload(pendingByStaff, row.full_name as string | null);
      return res.json({
        pending: {
          invitation: pendingByStaff,
          invitation_url: share.invitation_url,
          share_message: share.share_message,
          email: pendingByStaff.email,
          expires_at: pendingByStaff.expires_at,
        },
        expired: false,
      });
    }

    const { data: expiredRows } = await supabaseAdmin
      .from('user_invitations')
      .select('id')
      .eq('clinic_id', clinic_id)
      .eq('staff_member_id', staffId)
      .eq('status', 'expired')
      .limit(1);

    return res.json({ pending: null, expired: Boolean(expiredRows?.length) });
  } catch (e) {
    console.error('[hub_staff] pending-invite', e);
    return res.status(500).json({ error: 'Erro ao buscar convite' });
  }
};

/** POST /api/hub/staff/:id/link-account — vincula profissional a conta existente pelo e-mail de acesso. */
export const linkHubStaffAccount = async (req: Request, res: Response) => {
  try {
    const idParsed = uuidStr.safeParse(req.params.id);
    const body = linkStaffBodySchema.safeParse(req.body);
    if (!idParsed.success || !body.success) {
      return res.status(400).json({ error: 'clinic_id inválido' });
    }
    const clinic_id = body.data.clinic_id;
    const staffId = idParsed.data;

    const gate = await requireStaffRolesAssign(req, clinic_id);
    if (!gate.ok) return res.status(gate.status).json({ error: gate.error });

    const { data: row, error: loadErr } = await supabaseAdmin
      .from('hub_staff_members')
      .select(STAFF_SELECT)
      .eq('id', staffId)
      .eq('clinic_id', clinic_id)
      .is('deleted_at', null)
      .maybeSingle();
    if (loadErr || !row) return res.status(404).json({ error: 'Profissional não encontrado' });
    if (!row.has_hub_access) {
      return res.status(400).json({ error: 'Ative «Tem acesso ao PetMi Hub» antes de vincular a conta.' });
    }
    const email = (row.hub_access_email as string | null)?.trim();
    if (!email) {
      return res.status(400).json({ error: 'Informe o e-mail de acesso antes de vincular.' });
    }

    try {
      await assertCanInviteUser(clinic_id, email);
    } catch (e) {
      if (e instanceof PlanEntitlementError) {
        return res.status(403).json({ error: e.message, code: e.code, details: e.details });
      }
      throw e;
    }

    const link = await applyStaffHubAccessLink(staffId, clinic_id, {
      has_hub_access: true,
      hub_access_email: email,
      hub_access_role: row.hub_access_role as string | null,
      operational_areas: (row.operational_areas as string[] | null) ?? [],
    });

    const { data: fresh } = await supabaseAdmin
      .from('hub_staff_members')
      .select(STAFF_SELECT)
      .eq('id', staffId)
      .eq('clinic_id', clinic_id)
      .single();
    const [enriched] = await enrichStaffRows(clinic_id, [(fresh ?? row) as StaffRow]);
    return res.json({ staff: enriched, link });
  } catch (e) {
    console.error('[hub_staff] link-account', e);
    return res.status(400).json({ error: (e as Error)?.message || 'Erro ao vincular conta' });
  }
};

export const inviteHubStaff = async (req: Request, res: Response) => {
  const invited_by = req.user!.id;
  try {
    const idParsed = uuidStr.safeParse(req.params.id);
    const body = inviteStaffBodySchema.safeParse(req.body);
    if (!idParsed.success || !body.success) {
      return res.status(400).json({ error: 'clinic_id inválido' });
    }
    const clinic_id = body.data.clinic_id;
    const staffId = idParsed.data;

    const canStaff = await checkPermission(invited_by, clinic_id, 'hub.staff.invite');
    const canUserInvite = await checkPermission(invited_by, clinic_id, 'user.invite');
    if (!canStaff || !canUserInvite) {
      return res.status(403).json({ error: 'Sem permissão para enviar convite (requer convite de usuários e convite de equipe)' });
    }

    const { data: row, error: loadErr } = await supabaseAdmin
      .from('hub_staff_members')
      .select(STAFF_SELECT)
      .eq('id', staffId)
      .eq('clinic_id', clinic_id)
      .is('deleted_at', null)
      .maybeSingle();
    if (loadErr || !row) return res.status(404).json({ error: 'Profissional não encontrado' });

    if (!row.has_hub_access) return res.status(400).json({ error: 'Profissional sem acesso ao Hub — active «Tem acesso» primeiro' });
    const email = (row.hub_access_email as string | null)?.trim();
    if (!email) return res.status(400).json({ error: 'Defina o e-mail de acesso antes de convidar' });

    try {
      await assertCanInviteUser(clinic_id, email);
    } catch (e) {
      if (e instanceof PlanEntitlementError) {
        return res.status(403).json({ error: e.message, code: e.code, details: e.details });
      }
      throw e;
    }
    const role = row.hub_access_role as Role | null;
    if (!role) return res.status(400).json({ error: 'Defina o perfil de acesso antes de convidar' });
    const unit_id = row.default_unit_id as string | null;
    if (!unit_id) return res.status(400).json({ error: 'Defina a unidade padrão antes de convidar' });

    const { data: unitCheck } = await supabaseAdmin.from('units').select('id, clinic_id').eq('id', unit_id).maybeSingle();
    if (!unitCheck || unitCheck.clinic_id !== clinic_id) return res.status(400).json({ error: 'Unidade inválida' });

    const { data: existingUnitUsers } = await supabaseAdmin
      .from('clinic_users')
      .select('user_id')
      .eq('clinic_id', clinic_id)
      .eq('unit_id', unit_id);
    if (existingUnitUsers?.length) {
      for (const cu of existingUnitUsers) {
        const { data: authUser } = await supabaseAdmin.auth.admin.getUserById(cu.user_id as string);
        if (authUser?.user?.email?.toLowerCase() === email.toLowerCase()) {
          return res.status(400).json({ error: 'Este e-mail já está vinculado a esta unidade' });
        }
      }
    }

    await expireStalePendingInvitations({
      clinic_id,
      staff_member_id: staffId,
      email,
      unit_id,
    });

    const existingPending = await findValidPendingInvitation({
      clinic_id,
      staff_member_id: staffId,
      email,
      unit_id,
    });
    if (existingPending) {
      const share = await buildInviteSharePayload(existingPending, row.full_name as string | null);
      return res.status(200).json({
        invitation: existingPending,
        invitation_url: share.invitation_url,
        share_message: share.share_message,
        reused: true,
      });
    }

    const token = generateInvitationToken();
    const expires_at = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

    const { data: invRows, error: invErr } = await supabaseAdmin
      .from('user_invitations')
      .insert([
        {
          email,
          clinic_id,
          unit_id,
          role,
          invited_by,
          token,
          expires_at,
          staff_member_id: staffId,
        },
      ])
      .select();

    if (invErr || !invRows?.[0]) {
      console.error('[hub_staff] invite insert', invErr);
      return res.status(400).json({ error: invErr?.message || 'Erro ao criar convite' });
    }

    const invitation = invRows[0] as InvitationRow;
    const share = await buildInviteSharePayload(invitation, row.full_name as string | null);

    await sendInvitationEmail(email, token, clinic_id, unit_id, getRoleDisplayName(role), share.invitation_url);

    try {
      const { data: usersData } = await supabaseAdmin.auth.admin.listUsers();
      const existingAuthUser = usersData?.users?.find((u) => u.email?.toLowerCase() === email.toLowerCase());
      if (existingAuthUser?.id) {
        const { data: clinic } = await supabaseAdmin.from('clinics').select('name').eq('id', clinic_id).maybeSingle();
        const { data: unit } = await supabaseAdmin.from('units').select('name').eq('id', unit_id).maybeSingle();
        if (clinic && unit) {
          await createNotification({
            user_id: existingAuthUser.id,
            type: 'unit_invitation',
            title: 'Convite para Unidade',
            message: `Foi convidado para a unidade "${unit.name}" da clínica "${clinic.name}" como ${getRoleDisplayName(role)}`,
            link: `/accept-invitation?token=${token}`,
            entity_type: 'invitation',
            entity_id: invitation.id,
          });
        }
      }
    } catch (notifErr) {
      console.warn('[hub_staff] invite notification', notifErr);
    }

    const metadata = extractRequestMetadata(req);
    await createAuditLog({
      user_id: invited_by,
      clinic_id,
      unit_id,
      action: 'HUB_STAFF_INVITE',
      entity_type: 'invitation',
      entity_id: invitation.id,
      new_values: { email, role, staff_id: staffId },
      ...metadata,
    });

    return res.status(201).json({
      invitation,
      invitation_url: share.invitation_url,
      share_message: share.share_message,
      reused: false,
    });
  } catch (error: unknown) {
    console.error('[hub_staff] invite', error);
    return res.status(500).json({ error: 'Erro ao convidar' });
  }
};
