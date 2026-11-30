import type { Request, Response } from 'express';
import { z } from 'zod';
import { supabaseAdmin } from '../../config/supabase';
import {
  computeCommissionAmount,
  isHubCommissionServiceGroup,
  loadActiveCommissionRules,
  loadServiceGroupByTypeId,
  matchRuleForLine,
  rulesHaveServiceGroup,
  type CommissionRuleRow,
} from './hubCommissionAccrual';

const uuidStr = z.string().uuid();

function round2(n: number): number {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

const basisSchema = z.enum(['percent_of_sale', 'fixed_per_sale', 'fixed_per_unit']);
const serviceGroupSchema = z
  .string()
  .refine((v) => isHubCommissionServiceGroup(v), { message: 'service_group inválido' });

const RULE_SELECT = `
  *,
  hub_service_types ( id, name, code, service_group, active ),
  hub_inventory_items ( id, name, store_sku, active )
`;

const listRulesQuerySchema = z
  .object({
    clinic_id: uuidStr,
    include_inactive: z.enum(['true', 'false']).optional(),
  })
  .strict();

export const listHubCommissionRules = async (req: Request, res: Response) => {
  try {
    const parsed = listRulesQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).json({ error: 'clinic_id obrigatório (UUID)' });
    }
    const { clinic_id, include_inactive } = parsed.data;
    let q = supabaseAdmin
      .from('hub_commission_rules')
      .select(RULE_SELECT)
      .eq('clinic_id', clinic_id)
      .is('deleted_at', null)
      .order('created_at', { ascending: false });
    if (include_inactive !== 'true') {
      q = q.eq('active', true);
    }
    const { data, error } = await q;
    if (error) {
      if (String(error.message || '').includes('hub_commission_rules')) {
        return res.status(503).json({
          error: 'Tabela hub_commission_rules não encontrada. Aplique 038_create_hub_commission_rules.sql.',
        });
      }
      return res.status(500).json({ error: error.message });
    }
    return res.json({ rules: data ?? [] });
  } catch (e: unknown) {
    console.error('listHubCommissionRules', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

const upsertRuleBodySchema = z
  .object({
    clinic_id: uuidStr,
    hub_service_type_id: uuidStr.optional().nullable(),
    hub_inventory_item_id: uuidStr.optional().nullable(),
    service_group: serviceGroupSchema.optional().nullable(),
    basis: basisSchema,
    rate: z.number().nonnegative(),
    notes: z.string().trim().max(2000).optional().nullable(),
    active: z.boolean().optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    const hasService = Boolean(v.hub_service_type_id);
    const hasProduct = Boolean(v.hub_inventory_item_id);
    const hasGroup = Boolean(v.service_group);
    const count = Number(hasService) + Number(hasProduct) + Number(hasGroup);
    if (count !== 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          'Informe exatamente um alvo: hub_service_type_id, hub_inventory_item_id ou service_group',
      });
    }
    if (v.service_group && !isHubCommissionServiceGroup(v.service_group)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'service_group inválido',
      });
    }
  });

export const postHubCommissionRule = async (req: Request, res: Response) => {
  try {
    const parsed = upsertRuleBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Dados inválidos', details: parsed.error.flatten() });
    }
    const { clinic_id, basis, rate, notes, active } = parsed.data;
    const hub_service_type_id = parsed.data.hub_service_type_id ?? null;
    const hub_inventory_item_id = parsed.data.hub_inventory_item_id ?? null;
    const service_group = parsed.data.service_group ?? null;
    if (basis === 'percent_of_sale' && rate > 100) {
      return res.status(400).json({ error: 'Percentagem não pode exceder 100' });
    }

    if (hub_service_type_id) {
      const { data: st, error: stErr } = await supabaseAdmin
        .from('hub_service_types')
        .select('id, clinic_id')
        .eq('id', hub_service_type_id)
        .maybeSingle();
      if (stErr || !st || st.clinic_id !== clinic_id) {
        return res.status(400).json({ error: 'Tipo de serviço inválido para esta clínica' });
      }
    } else if (hub_inventory_item_id) {
      const { data: item, error: itemErr } = await supabaseAdmin
        .from('hub_inventory_items')
        .select('id, clinic_id, deleted_at')
        .eq('id', hub_inventory_item_id)
        .maybeSingle();
      if (itemErr || !item || item.clinic_id !== clinic_id || item.deleted_at) {
        return res.status(400).json({ error: 'Produto inválido para esta clínica' });
      }
    }

    let existingQuery = supabaseAdmin
      .from('hub_commission_rules')
      .select('id')
      .eq('clinic_id', clinic_id)
      .is('deleted_at', null);
    if (hub_service_type_id) {
      existingQuery = existingQuery.eq('hub_service_type_id', hub_service_type_id);
    } else if (hub_inventory_item_id) {
      existingQuery = existingQuery.eq('hub_inventory_item_id', hub_inventory_item_id);
    } else {
      existingQuery = existingQuery.eq('service_group', service_group as string);
    }
    const { data: existing } = await existingQuery.maybeSingle();

    const row = {
      clinic_id,
      hub_service_type_id,
      hub_inventory_item_id,
      service_group,
      basis,
      rate: round2(rate),
      notes: notes ?? null,
      active: active ?? true,
    };

    if (existing?.id) {
      const { data, error } = await supabaseAdmin
        .from('hub_commission_rules')
        .update(row)
        .eq('id', existing.id as string)
        .eq('clinic_id', clinic_id)
        .select(RULE_SELECT)
        .single();
      if (error) return res.status(500).json({ error: error.message });
      return res.json({ rule: data });
    }

    const { data, error } = await supabaseAdmin
      .from('hub_commission_rules')
      .insert(row)
      .select(RULE_SELECT)
      .single();
    if (error) {
      if (String(error.message || '').includes('hub_commission_rules')) {
        return res.status(503).json({
          error: 'Tabela hub_commission_rules não encontrada. Aplique 038_create_hub_commission_rules.sql.',
        });
      }
      return res.status(500).json({ error: error.message });
    }
    return res.status(201).json({ rule: data });
  } catch (e: unknown) {
    console.error('postHubCommissionRule', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

const patchRuleBodySchema = z
  .object({
    clinic_id: uuidStr,
    basis: basisSchema.optional(),
    rate: z.number().nonnegative().optional(),
    notes: z.string().trim().max(2000).optional().nullable(),
    active: z.boolean().optional(),
  })
  .strict();

export const patchHubCommissionRule = async (req: Request, res: Response) => {
  try {
    const idParsed = uuidStr.safeParse(req.params.id);
    const parsed = patchRuleBodySchema.safeParse(req.body);
    if (!idParsed.success || !parsed.success) {
      return res.status(400).json({ error: 'Dados inválidos' });
    }
    const { clinic_id, basis, rate, notes, active } = parsed.data;
    const { data: rule, error: rErr } = await supabaseAdmin
      .from('hub_commission_rules')
      .select('id, clinic_id, basis')
      .eq('id', idParsed.data)
      .is('deleted_at', null)
      .maybeSingle();
    if (rErr || !rule || rule.clinic_id !== clinic_id) return res.status(404).json({ error: 'Regra não encontrada' });

    const nextBasis = basis ?? (rule.basis as string);
    const nextRate = rate !== undefined ? round2(rate) : undefined;
    if (nextBasis === 'percent_of_sale' && nextRate !== undefined && nextRate > 100) {
      return res.status(400).json({ error: 'Percentagem não pode exceder 100' });
    }

    const patch: Record<string, unknown> = {};
    if (basis !== undefined) patch.basis = basis;
    if (rate !== undefined) patch.rate = nextRate;
    if (notes !== undefined) patch.notes = notes;
    if (active !== undefined) patch.active = active;

    const { data, error } = await supabaseAdmin
      .from('hub_commission_rules')
      .update(patch)
      .eq('id', idParsed.data)
      .select(RULE_SELECT)
      .single();
    if (error) return res.status(500).json({ error: error.message });
    return res.json({ rule: data });
  } catch (e: unknown) {
    console.error('patchHubCommissionRule', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

const deleteRuleQuerySchema = z
  .object({
    clinic_id: uuidStr,
  })
  .strict();

export const deleteHubCommissionRule = async (req: Request, res: Response) => {
  try {
    const idParsed = uuidStr.safeParse(req.params.id);
    const parsed = deleteRuleQuerySchema.safeParse(req.query);
    if (!idParsed.success || !parsed.success) {
      return res.status(400).json({ error: 'clinic_id obrigatório na query' });
    }
    const { clinic_id } = parsed.data;
    const { data: rule, error: rErr } = await supabaseAdmin
      .from('hub_commission_rules')
      .select('id, clinic_id')
      .eq('id', idParsed.data)
      .is('deleted_at', null)
      .maybeSingle();
    if (rErr || !rule || rule.clinic_id !== clinic_id) return res.status(404).json({ error: 'Regra não encontrada' });

    const now = new Date().toISOString();
    const { error } = await supabaseAdmin
      .from('hub_commission_rules')
      .update({ deleted_at: now, active: false })
      .eq('id', idParsed.data);
    if (error) return res.status(500).json({ error: error.message });
    return res.json({ ok: true });
  } catch (e: unknown) {
    console.error('deleteHubCommissionRule', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

const previewQuerySchema = z
  .object({
    clinic_id: uuidStr,
    receivable_id: uuidStr,
  })
  .strict();

export const getHubCommissionPreview = async (req: Request, res: Response) => {
  try {
    const parsed = previewQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).json({ error: 'clinic_id e receivable_id obrigatórios' });
    }
    const { clinic_id, receivable_id } = parsed.data;

    const { data: rec, error: recErr } = await supabaseAdmin
      .from('hub_receivables')
      .select('id, clinic_id, final_amount')
      .eq('id', receivable_id)
      .eq('clinic_id', clinic_id)
      .maybeSingle();
    if (recErr || !rec || rec.clinic_id !== clinic_id) {
      return res.status(404).json({ error: 'Recebível não encontrado' });
    }

    const { data: lines, error: lnErr } = await supabaseAdmin
      .from('hub_receivable_lines')
      .select(
        'id, hub_service_type_id, hub_inventory_item_id, description, quantity, line_total, line_kind, commission_accrued_at, commission_basis_amount, commission_original_amount, commission_rule_basis, commission_rule_rate',
      )
      .eq('receivable_id', receivable_id)
      .eq('clinic_id', clinic_id)
      .order('sort_order', { ascending: true });
    if (lnErr) return res.status(500).json({ error: lnErr.message });

    const hasSnapshot = (lines ?? []).some((ln) => Boolean(ln.commission_accrued_at));

    type LinePreview = {
      line_id: string;
      description: string;
      line_total: number;
      hub_service_type_id: string | null;
      hub_inventory_item_id: string | null;
      basis: string | null;
      rate: number | null;
      commission_amount: number;
      from_snapshot?: boolean;
    };

    const out: LinePreview[] = [];
    let total = 0;

    if (hasSnapshot) {
      for (const ln of lines ?? []) {
        if (!ln.commission_accrued_at) continue;
        const commission = round2(Number(ln.commission_original_amount ?? 0));
        const basisAmount = round2(Number(ln.commission_basis_amount ?? ln.line_total ?? 0));
        total = round2(total + commission);
        out.push({
          line_id: ln.id as string,
          description: String(ln.description ?? ''),
          line_total: basisAmount,
          hub_service_type_id: (ln.hub_service_type_id as string) ?? null,
          hub_inventory_item_id: (ln.hub_inventory_item_id as string) ?? null,
          basis: (ln.commission_rule_basis as string | null) ?? null,
          rate: ln.commission_rule_rate != null ? Number(ln.commission_rule_rate) : null,
          commission_amount: commission,
          from_snapshot: true,
        });
      }
    } else {
      let rules: CommissionRuleRow[];
      try {
        rules = await loadActiveCommissionRules(clinic_id);
      } catch (e: unknown) {
        const msg = (e as Error)?.message || '';
        if (msg.includes('hub_commission_rules')) {
          return res.status(503).json({
            error: 'Tabela hub_commission_rules não encontrada. Aplique 038_create_hub_commission_rules.sql.',
          });
        }
        throw e;
      }

      const groupByTypeId = rulesHaveServiceGroup(rules)
        ? await loadServiceGroupByTypeId(
            clinic_id,
            (lines ?? []).map((ln) => (ln.hub_service_type_id as string | null) ?? null),
          )
        : null;

      for (const ln of lines ?? []) {
        const lineTotal = round2(Number(ln.line_total ?? 0));
        const qty = Number(ln.quantity ?? 1) || 1;
        const stId = (ln.hub_service_type_id as string) ?? null;
        const itemId = (ln.hub_inventory_item_id as string) ?? null;
        const lineKind = String(ln.line_kind ?? '');
        const itemKind =
          lineKind === 'product' || (itemId && !stId) ? 'product' : stId ? 'service' : null;
        const rule = matchRuleForLine(
          rules,
          {
            hub_service_type_id: stId,
            hub_inventory_item_id: itemId,
            item_kind: itemKind,
          },
          groupByTypeId,
        );
        const commission = computeCommissionAmount(rule, lineTotal, qty);
        total = round2(total + commission);
        out.push({
          line_id: ln.id as string,
          description: String(ln.description ?? ''),
          line_total: lineTotal,
          hub_service_type_id: stId,
          hub_inventory_item_id: itemId,
          basis: rule?.basis ?? null,
          rate: rule != null ? Number(rule.rate) : null,
          commission_amount: commission,
          from_snapshot: false,
        });
      }
    }

    return res.json({
      receivable_id,
      receivable_final_amount: Number(rec.final_amount ?? 0),
      lines: out,
      total_commission: total,
      from_snapshot: hasSnapshot,
    });
  } catch (e: unknown) {
    console.error('getHubCommissionPreview', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};
