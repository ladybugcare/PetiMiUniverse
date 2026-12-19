import type { Request, Response } from 'express';
import { z } from 'zod';
import { supabaseAdmin } from '../../config/supabase';
import {
  firstZodFieldMessage,
  isValidBrPhone,
  normalizeBrTaxId,
} from '../../utils/brTaxId';
import { getOrCreateHubClinicSettings } from './hubClinicSettingsController';
import { resolveGuardianTaxId, type GuardianClientKind } from './hubGuardianTaxIdPolicy';

const uuidStr = z.string().uuid();

/** Colunas persistidas em `hub_guardians` (exceto deleted_at em create). */
const GUARDIAN_SELECT =
  'id, clinic_id, full_name, phone, email, notes, created_at, updated_at, deleted_at, client_kind, legal_name, birth_date, sex, tax_id, id_doc_type, id_doc_number, lead_source, postal_code, state, city, district, street, street_number, complement, client_status';

const clientKindSchema = z.enum(['individual', 'company']);
const clientStatusSchema = z.enum(['active', 'inactive']);
const sexSchema = z.enum(['M', 'F', 'U']).optional().nullable();

function normalizeGuardianTaxId(raw: string | null | undefined): string {
  return normalizeBrTaxId(raw);
}

const taxIdInputSchema = z
  .union([z.string(), z.null(), z.undefined()])
  .transform((v) => {
    if (v === undefined) return undefined;
    if (v === null) return null;
    const trimmed = String(v).trim();
    return trimmed === '' ? null : trimmed;
  })
  .refine((v) => v === undefined || v === null || v.length <= 32, { message: 'CPF/CNPJ muito longo' });

const phoneCreateSchema = z
  .string({ message: 'Telefone é obrigatório' })
  .trim()
  .min(1, 'Telefone é obrigatório')
  .max(40, 'Telefone muito longo')
  .refine((v) => isValidBrPhone(v), {
    message: 'Telefone inválido (use DDD + número)',
  });

async function findDuplicateGuardianByTaxId(
  clinicId: string,
  taxId: string,
  excludeId?: string,
): Promise<{ id: string; full_name: string } | null> {
  const taxNorm = normalizeGuardianTaxId(taxId);
  if (!taxNorm) return null;
  const { data, error } = await supabaseAdmin
    .from('hub_guardians')
    .select('id, full_name, tax_id')
    .eq('clinic_id', clinicId)
    .is('deleted_at', null)
    .limit(200);
  if (error) {
    console.error('[hub_guardians] duplicate tax lookup', error);
    throw error;
  }
  for (const row of data ?? []) {
    if (excludeId && row.id === excludeId) continue;
    if (normalizeGuardianTaxId(row.tax_id as string | null) === taxNorm) {
      return { id: row.id as string, full_name: String(row.full_name ?? '') };
    }
  }
  return null;
}

const optionalTrimmed = (max: number) =>
  z
    .union([z.string(), z.null(), z.undefined()])
    .transform((v) => (v === undefined || v === null ? undefined : String(v).trim()))
    .transform((v) => (v === '' ? null : v))
    .refine((v) => v === null || v === undefined || v.length <= max, { message: 'Texto muito longo' });

const createHubGuardianBodySchema = z.object({
  clinic_id: uuidStr,
  full_name: z.string().trim().min(1, 'Nome é obrigatório').max(200, 'Nome deve ter no máximo 200 caracteres'),
  phone: phoneCreateSchema,
  email: optionalTrimmed(254).optional(),
  notes: optionalTrimmed(8000).optional(),
  client_kind: clientKindSchema.optional(),
  legal_name: optionalTrimmed(200).optional(),
  birth_date: z
    .union([z.string(), z.null(), z.undefined()])
    .optional()
    .transform((v) => (v === undefined || v === null || v === '' ? undefined : String(v)))
    .refine((v) => v === undefined || /^\d{4}-\d{2}-\d{2}$/.test(v), { message: 'Data inválida (use AAAA-MM-DD)' }),
  sex: sexSchema,
  tax_id: taxIdInputSchema.optional(),
  id_doc_type: optionalTrimmed(80).optional(),
  id_doc_number: optionalTrimmed(80).optional(),
  lead_source: optionalTrimmed(120).optional(),
  postal_code: optionalTrimmed(16).optional(),
  state: optionalTrimmed(80).optional(),
  city: optionalTrimmed(120).optional(),
  district: optionalTrimmed(120).optional(),
  street: optionalTrimmed(200).optional(),
  street_number: optionalTrimmed(32).optional(),
  complement: optionalTrimmed(120).optional(),
  client_status: clientStatusSchema.optional(),
});

const updateHubGuardianBodySchema = z.object({
  clinic_id: uuidStr,
  full_name: z.string().trim().min(1).max(200, 'Nome deve ter no máximo 200 caracteres').optional(),
  phone: z
    .string()
    .trim()
    .max(40)
    .optional()
    .nullable()
    .refine((v) => v === undefined || v === null || v === '' || isValidBrPhone(v), {
      message: 'Telefone inválido (use DDD + número)',
    }),
  email: optionalTrimmed(254).optional(),
  notes: optionalTrimmed(8000).optional(),
  /** true = soft delete; false = restaurar */
  archived: z.boolean().optional(),
  client_kind: clientKindSchema.optional(),
  legal_name: optionalTrimmed(200).optional(),
  birth_date: z
    .union([z.string(), z.null(), z.undefined()])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === null || v === '' ? null : String(v)))
    .refine((v) => v === undefined || v === null || /^\d{4}-\d{2}-\d{2}$/.test(v), {
      message: 'Data inválida (use AAAA-MM-DD)',
    }),
  sex: z.enum(['M', 'F', 'U']).nullable().optional(),
  tax_id: taxIdInputSchema.optional(),
  id_doc_type: optionalTrimmed(80).optional(),
  id_doc_number: optionalTrimmed(80).optional(),
  lead_source: optionalTrimmed(120).optional(),
  postal_code: optionalTrimmed(16).optional(),
  state: optionalTrimmed(80).optional(),
  city: optionalTrimmed(120).optional(),
  district: optionalTrimmed(120).optional(),
  street: optionalTrimmed(200).optional(),
  street_number: optionalTrimmed(32).optional(),
  complement: optionalTrimmed(120).optional(),
  client_status: clientStatusSchema.optional(),
});

export type HubGuardianPetRow = {
  id: string;
  name: string;
  species: string;
  breed: string | null;
  sex: string | null;
  role: 'primary' | 'secondary';
  size_tier: string;
  coat_type: string | null;
  coat_color: string | null;
  birth_date: string | null;
  avatar_url: string | null;
};

/** Evita HeadersOverflow no PostgREST (~16KB) em `.in('id', [muitos UUIDs])`. */
function chunkIds(ids: string[], size = 80): string[][] {
  const out: string[][] = [];
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
  return out;
}

async function fetchPetsByGuardianIds(
  clinicId: string,
  guardianIds: string[]
): Promise<Map<string, HubGuardianPetRow[]>> {
  const map = new Map<string, HubGuardianPetRow[]>();
  if (guardianIds.length === 0) return map;

  type PetEmbed = {
    id: string;
    name: string;
    species: string;
    breed: string | null;
    sex: string | null;
    size_tier: string;
    coat_type: string | null;
    coat_color: string | null;
    birth_date: string | null;
    avatar_url: string | null;
    clinic_id: string;
    deleted_at: string | null;
    deceased_at: string | null;
    death_invalidated_at: string | null;
  };
  type LinkRow = {
    guardian_id: string;
    role: string;
    hub_pets: PetEmbed | PetEmbed[] | null;
  };

  const data: LinkRow[] = [];
  for (const part of chunkIds(guardianIds)) {
    const { data: chunk, error } = await supabaseAdmin
      .from('hub_pet_guardians')
      .select(
        'guardian_id, role, hub_pets(id, name, species, breed, sex, size_tier, coat_type, coat_color, birth_date, avatar_url, clinic_id, deleted_at, deceased_at, death_invalidated_at)'
      )
      .in('guardian_id', part);

    if (error) {
      console.error('[hub_guardians] fetchPetsByGuardianIds', error);
      return map;
    }
    data.push(...((chunk ?? []) as unknown as LinkRow[]));
  }

  const { isPetEligibleForNewOp } = await import('./petDeathService');
  for (const row of data) {
    const rawPet = row.hub_pets;
    const pet = Array.isArray(rawPet) ? rawPet[0] : rawPet;
    if (!pet || pet.clinic_id !== clinicId || !isPetEligibleForNewOp(pet)) continue;
    if (row.role !== 'primary' && row.role !== 'secondary') continue;
    const list = map.get(row.guardian_id) ?? [];
    list.push({
      id: pet.id,
      name: pet.name,
      species: pet.species,
      breed: pet.breed?.trim() || null,
      sex: pet.sex ?? null,
      role: row.role as 'primary' | 'secondary',
      size_tier: pet.size_tier || 'medio',
      coat_type: pet.coat_type ?? null,
      coat_color: pet.coat_color?.trim() || null,
      birth_date: pet.birth_date ?? null,
      avatar_url: pet.avatar_url?.trim() || null,
    });
    map.set(row.guardian_id, list);
  }

  for (const [, list] of map) {
    list.sort((a, b) => {
      if (a.role === 'primary' && b.role !== 'primary') return -1;
      if (a.role !== 'primary' && b.role === 'primary') return 1;
      return a.name.localeCompare(b.name);
    });
  }

  return map;
}

function startOfUtcMonth(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1, 0, 0, 0, 0));
}

export const getHubGuardianStats = async (req: Request, res: Response) => {
  try {
    const parsed = uuidStr.safeParse(req.query.clinic_id);
    if (!parsed.success) {
      return res.status(400).json({ error: 'clinic_id é obrigatório e deve ser UUID' });
    }
    const clinic_id = parsed.data;
    const monthStart = startOfUtcMonth(new Date()).toISOString();

    const [
      { count: totalAll, error: e1 },
      { count: activeStatus, error: e2 },
      { count: newMonth, error: e3 },
      petsRes,
    ] = await Promise.all([
      supabaseAdmin
        .from('hub_guardians')
        .select('id', { count: 'exact', head: true })
        .eq('clinic_id', clinic_id)
        .is('deleted_at', null),
      supabaseAdmin
        .from('hub_guardians')
        .select('id', { count: 'exact', head: true })
        .eq('clinic_id', clinic_id)
        .eq('client_status', 'active')
        .is('deleted_at', null),
      supabaseAdmin
        .from('hub_guardians')
        .select('id', { count: 'exact', head: true })
        .eq('clinic_id', clinic_id)
        .is('deleted_at', null)
        .gte('created_at', monthStart),
      supabaseAdmin
        .from('hub_pets')
        .select('id, hub_pet_guardians(guardian_id)')
        .eq('clinic_id', clinic_id)
        .is('deleted_at', null),
    ]);

    if (e1 || e2 || e3) {
      console.error('[hub_guardians] stats counts', e1, e2, e3);
      return res.status(500).json({ error: 'Erro ao calcular estatísticas' });
    }

    const guardianWithPet = new Set<string>();
    if (petsRes.data) {
      for (const pet of petsRes.data as { hub_pet_guardians: { guardian_id: string }[] | null }[]) {
        const links = pet.hub_pet_guardians;
        if (!links) continue;
        for (const l of links) {
          guardianWithPet.add(l.guardian_id);
        }
      }
    }

    const total = totalAll ?? 0;
    const active_operational = activeStatus ?? 0;
    const new_this_month = newMonth ?? 0;
    const with_pets = guardianWithPet.size;

    return res.json({
      stats: {
        total,
        active_operational,
        new_this_month,
        with_pets,
        /** Percentagens 0–100 para UI */
        pct_active: total > 0 ? Math.round((active_operational / total) * 100) : 0,
        pct_with_pets: total > 0 ? Math.round((with_pets / total) * 100) : 0,
      },
    });
  } catch (e) {
    console.error('[hub_guardians] stats', e);
    return res.status(500).json({ error: 'Erro interno' });
  }
};

export const getHubGuardianById = async (req: Request, res: Response) => {
  try {
    const idParsed = uuidStr.safeParse(req.params.id);
    if (!idParsed.success) {
      return res.status(400).json({ error: 'id inválido' });
    }
    const id = idParsed.data;

    const clinicParsed = uuidStr.safeParse(req.query.clinic_id);
    if (!clinicParsed.success) {
      return res.status(400).json({ error: 'clinic_id é obrigatório e deve ser UUID' });
    }
    const clinic_id = clinicParsed.data;

    const { data: row, error } = await supabaseAdmin
      .from('hub_guardians')
      .select(GUARDIAN_SELECT)
      .eq('id', id)
      .eq('clinic_id', clinic_id)
      .is('deleted_at', null)
      .maybeSingle();

    if (error) {
      console.error('[hub_guardians] getById', error);
      return res.status(500).json({ error: 'Erro ao carregar cliente' });
    }
    if (!row) {
      return res.status(404).json({ error: 'Cliente não encontrado' });
    }

    const petMap = await fetchPetsByGuardianIds(clinic_id, [id]);
    const pets = petMap.get(id) ?? [];

    return res.json({ guardian: row, pets });
  } catch (e) {
    console.error('[hub_guardians] getById', e);
    return res.status(500).json({ error: 'Erro interno' });
  }
};

export const listHubGuardians = async (req: Request, res: Response) => {
  try {
    const parsed = uuidStr.safeParse(req.query.clinic_id);
    if (!parsed.success) {
      return res.status(400).json({ error: 'clinic_id é obrigatório e deve ser UUID' });
    }
    const clinic_id = parsed.data;

    const kind = z.enum(['individual', 'company', 'all']).optional().safeParse(req.query.kind);
    const status = z.enum(['active', 'inactive', 'all']).optional().safeParse(req.query.status);
    const qRaw = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const careLocationKind = z
      .enum(['own_unit', 'partner_clinic'])
      .optional()
      .safeParse(req.query.care_location_kind);
    const partnerClinicId = uuidStr.safeParse(req.query.hub_partner_clinic_id);

    let guardianIdsFilter: string[] | null = null;
    if (
      (careLocationKind.success && careLocationKind.data) ||
      partnerClinicId.success
    ) {
      let encQ = supabaseAdmin
        .from('hub_encounters')
        .select('guardian_id')
        .eq('clinic_id', clinic_id)
        .is('deleted_at', null)
        .not('guardian_id', 'is', null);
      if (careLocationKind.success && careLocationKind.data) {
        encQ = encQ.eq('care_location_kind', careLocationKind.data);
      }
      if (partnerClinicId.success) {
        encQ = encQ.eq('hub_partner_clinic_id', partnerClinicId.data);
      }
      const { data: encRows, error: encErr } = await encQ;
      if (encErr) {
        console.error('[hub_guardians] list care_location filter', encErr);
        return res.status(500).json({ error: 'Erro ao filtrar tutores por local' });
      }
      guardianIdsFilter = [
        ...new Set(
          (encRows ?? [])
            .map((r: { guardian_id: string | null }) => r.guardian_id)
            .filter(Boolean) as string[],
        ),
      ];
      if (guardianIdsFilter.length === 0) {
        return res.json({ guardians: [] });
      }
    }

    let query = supabaseAdmin
      .from('hub_guardians')
      .select(GUARDIAN_SELECT)
      .eq('clinic_id', clinic_id)
      .is('deleted_at', null)
      .order('full_name', { ascending: true });

    if (guardianIdsFilter) {
      query = query.in('id', guardianIdsFilter);
    }
    if (kind.success && kind.data && kind.data !== 'all') {
      query = query.eq('client_kind', kind.data);
    }
    if (status.success && status.data && status.data !== 'all') {
      query = query.eq('client_status', status.data);
    }
    if (qRaw.length > 0) {
      const safe = qRaw.replace(/%/g, '').replace(/,/g, ' ').trim();
      if (safe.length > 0) {
        const p = `%${safe}%`;
        query = query.or(`full_name.ilike.${p},phone.ilike.${p},email.ilike.${p},legal_name.ilike.${p}`);
      }
    }

    const { data, error } = await query;

    if (error) {
      console.error('[hub_guardians] list', error);
      return res.status(500).json({ error: 'Erro ao listar tutores' });
    }

    let rows = data ?? [];
    const qDigits = qRaw.replace(/\D/g, '');
    if (qDigits.length === 11 || qDigits.length === 14) {
      const { data: taxRows, error: taxErr } = await supabaseAdmin
        .from('hub_guardians')
        .select(GUARDIAN_SELECT)
        .eq('clinic_id', clinic_id)
        .is('deleted_at', null);
      if (taxErr) {
        console.error('[hub_guardians] list tax match', taxErr);
        return res.status(500).json({ error: 'Erro ao listar tutores' });
      }
      const seen = new Set(rows.map((r) => r.id as string));
      for (const g of taxRows ?? []) {
        if (seen.has(g.id as string)) continue;
        if (normalizeGuardianTaxId(g.tax_id as string | null) !== qDigits) continue;
        if (kind.success && kind.data && kind.data !== 'all' && g.client_kind !== kind.data) continue;
        if (status.success && status.data && status.data !== 'all' && g.client_status !== status.data) continue;
        rows.push(g);
        seen.add(g.id as string);
      }
    }
    const ids = rows.map((r) => r.id);
    const petMap = await fetchPetsByGuardianIds(clinic_id, ids);

    const guardians = rows.map((g) => ({
      ...g,
      pets: petMap.get(g.id) ?? [],
    }));

    return res.json({ guardians });
  } catch (e) {
    console.error('[hub_guardians] list', e);
    return res.status(500).json({ error: 'Erro interno' });
  }
};

export const createHubGuardian = async (req: Request, res: Response) => {
  try {
    const body = createHubGuardianBodySchema.safeParse(req.body);
    if (!body.success) {
      const flat = body.error.flatten();
      return res.status(400).json({ error: firstZodFieldMessage(flat), details: flat });
    }
    const d = body.data;
    const clientKind: GuardianClientKind = d.client_kind ?? 'individual';
    const settings = await getOrCreateHubClinicSettings(d.clinic_id);
    const taxDecision = resolveGuardianTaxId({
      clientKind,
      taxIdRaw: d.tax_id ?? null,
      guardianCpfRequired: settings.guardian_cpf_required,
    });
    if (!taxDecision.ok) {
      return res.status(400).json({ error: taxDecision.message });
    }

    if (taxDecision.taxId) {
      const dup = await findDuplicateGuardianByTaxId(d.clinic_id, taxDecision.taxId);
      if (dup) {
        return res.status(409).json({
          error: `Já existe tutor com este CPF/CNPJ (${dup.full_name}).`,
          duplicate_guardian: dup,
        });
      }
    }

    const row: Record<string, unknown> = {
      clinic_id: d.clinic_id,
      full_name: d.full_name,
      phone: d.phone,
      email: d.email ?? null,
      notes: d.notes ?? null,
      deleted_at: null,
      client_kind: clientKind,
      legal_name: d.legal_name ?? null,
      birth_date: d.birth_date ?? null,
      sex: d.sex ?? null,
      tax_id: taxDecision.taxId,
      id_doc_type: d.id_doc_type ?? null,
      id_doc_number: d.id_doc_number ?? null,
      lead_source: d.lead_source ?? null,
      postal_code: d.postal_code ?? null,
      state: d.state ?? null,
      city: d.city ?? null,
      district: d.district ?? null,
      street: d.street ?? null,
      street_number: d.street_number ?? null,
      complement: d.complement ?? null,
      client_status: d.client_status ?? 'active',
    };

    const { data, error } = await supabaseAdmin
      .from('hub_guardians')
      .insert([row])
      .select(GUARDIAN_SELECT)
      .single();

    if (error) {
      console.error('[hub_guardians] create', error);
      return res.status(500).json({ error: 'Erro ao criar tutor' });
    }

    return res.status(201).json({ guardian: data, pets: [] });
  } catch (e) {
    console.error('[hub_guardians] create', e);
    return res.status(500).json({ error: 'Erro interno' });
  }
};

export const updateHubGuardian = async (req: Request, res: Response) => {
  try {
    const idParsed = uuidStr.safeParse(req.params.id);
    if (!idParsed.success) {
      return res.status(400).json({ error: 'id inválido' });
    }
    const id = idParsed.data;

    const body = updateHubGuardianBodySchema.safeParse(req.body);
    if (!body.success) {
      const flat = body.error.flatten();
      return res.status(400).json({ error: firstZodFieldMessage(flat), details: flat });
    }
    const d = body.data;
    const { clinic_id, archived } = d;

    const { data: existing, error: fetchErr } = await supabaseAdmin
      .from('hub_guardians')
      .select('id, clinic_id, deleted_at, client_kind, tax_id')
      .eq('id', id)
      .maybeSingle();

    if (fetchErr || !existing) {
      return res.status(404).json({ error: 'Tutor não encontrado' });
    }
    if (existing.clinic_id !== clinic_id) {
      return res.status(403).json({ error: 'Tutor não pertence a esta clínica' });
    }

    const taxOrKindChanging = d.tax_id !== undefined || d.client_kind !== undefined;
    let resolvedTaxId: string | null | undefined;
    if (taxOrKindChanging) {
      const settings = await getOrCreateHubClinicSettings(clinic_id);
      const effectiveKind: GuardianClientKind =
        d.client_kind ?? ((existing.client_kind as GuardianClientKind) || 'individual');
      const effectiveTaxRaw =
        d.tax_id !== undefined ? d.tax_id : ((existing.tax_id as string | null) ?? null);
      const taxDecision = resolveGuardianTaxId({
        clientKind: effectiveKind,
        taxIdRaw: effectiveTaxRaw,
        guardianCpfRequired: settings.guardian_cpf_required,
      });
      if (!taxDecision.ok) {
        return res.status(400).json({ error: taxDecision.message });
      }
      resolvedTaxId = taxDecision.taxId;
      if (resolvedTaxId) {
        const dup = await findDuplicateGuardianByTaxId(clinic_id, resolvedTaxId, id);
        if (dup) {
          return res.status(409).json({
            error: `Já existe tutor com este CPF/CNPJ (${dup.full_name}).`,
            duplicate_guardian: dup,
          });
        }
      }
    }

    const patch: Record<string, unknown> = {};

    if (archived === true) {
      patch.deleted_at = new Date().toISOString();
    } else if (archived === false) {
      patch.deleted_at = null;
    }

    if (d.full_name !== undefined) patch.full_name = d.full_name;
    if (d.phone !== undefined) patch.phone = d.phone;
    if (d.email !== undefined) {
      patch.email = d.email && String(d.email).trim() !== '' ? String(d.email).trim() : null;
    }
    if (d.notes !== undefined) patch.notes = d.notes;
    if (d.client_kind !== undefined) patch.client_kind = d.client_kind;
    if (d.legal_name !== undefined) patch.legal_name = d.legal_name;
    if (d.birth_date !== undefined) patch.birth_date = d.birth_date;
    if (d.sex !== undefined) patch.sex = d.sex;
    if (resolvedTaxId !== undefined) patch.tax_id = resolvedTaxId;
    if (d.id_doc_type !== undefined) patch.id_doc_type = d.id_doc_type;
    if (d.id_doc_number !== undefined) patch.id_doc_number = d.id_doc_number;
    if (d.lead_source !== undefined) patch.lead_source = d.lead_source;
    if (d.postal_code !== undefined) patch.postal_code = d.postal_code;
    if (d.state !== undefined) patch.state = d.state;
    if (d.city !== undefined) patch.city = d.city;
    if (d.district !== undefined) patch.district = d.district;
    if (d.street !== undefined) patch.street = d.street;
    if (d.street_number !== undefined) patch.street_number = d.street_number;
    if (d.complement !== undefined) patch.complement = d.complement;
    if (d.client_status !== undefined) patch.client_status = d.client_status;

    if (Object.keys(patch).length === 0) {
      return res.status(400).json({ error: 'Nenhum campo para atualizar' });
    }

    const { data, error } = await supabaseAdmin
      .from('hub_guardians')
      .update(patch)
      .eq('id', id)
      .eq('clinic_id', clinic_id)
      .select(GUARDIAN_SELECT)
      .maybeSingle();

    if (error) {
      console.error('[hub_guardians] update', error);
      return res.status(500).json({ error: 'Erro ao atualizar tutor' });
    }

    const petMap = await fetchPetsByGuardianIds(clinic_id, [id]);
    const pets = petMap.get(id) ?? [];

    return res.json({ guardian: data, pets });
  } catch (e) {
    console.error('[hub_guardians] update', e);
    return res.status(500).json({ error: 'Erro interno' });
  }
};
