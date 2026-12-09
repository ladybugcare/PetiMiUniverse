/**
 * Simulação de emissão em homologação (sefaz-sim, certificados sintéticos).
 * Nada é persistido; a numeração é prévia (não consome a sequência real).
 * Emitente, configuração, códigos e descrições vêm do banco; do corpo só vêm
 * unidade, itens do catálogo, quantidades, valores, descontos, pagamentos e tomador.
 */

import { FiscalBlockedError } from './fiscalBlock';
import { loadUnitEmissionContext, peekNextDocumentNumber, type FiscalEmissionContext } from './fiscalEmissionContext';
import {
  lineGrossCents,
  planIssueItems,
  quantityMilli,
  validateIssueItems,
  type FiscalIssueItemInput,
} from './fiscalIssueInput';
import { resolveNfseDps, type NfseDocumentLine } from './fiscalNfseTaxResolution';
import { fiscalTomadorLookup } from './fiscalRepository';
import { resolveFiscalTomador, type FiscalTomadorInput } from './fiscalTomador';

export type SimulationItemInput = FiscalIssueItemInput;

export type SimulationPaymentInput = {
  t_pag: '01' | '03' | '04' | '17' | '18' | '99';
  amount_cents: number;
};

export const NFCE_CRT_BY_REGIME: Record<string, Array<'1' | '2' | '3' | '4'>> = {
  simples_me_epp: ['1', '2'],
  simples_mei: ['4'],
  normal: ['3'],
};

function simRegistry(ctx: FiscalEmissionContext) {
  const e = ctx.emitter;
  const missing: string[] = [];
  if (!e.address_street?.trim()) missing.push('logradouro');
  if (!e.address_number?.trim()) missing.push('número');
  if (!e.address_district?.trim()) missing.push('bairro');
  if (!e.address_city?.trim()) missing.push('cidade');
  if (!e.address_uf?.trim()) missing.push('UF');
  if (String(e.address_cep ?? '').replace(/\D+/g, '').length !== 8) missing.push('CEP');
  if (missing.length > 0) {
    throw new FiscalBlockedError(
      'FISCAL_EMITTER_ADDRESS_INCOMPLETE',
      `Endereço do emitente incompleto: ${missing.join(', ')}.`,
      ['Complete o endereço no cadastro do emitente.'],
    );
  }
  return {
    prestadorNome: e.legal_name,
    municipioNome: String(e.address_city),
    endereco: {
      xLgr: String(e.address_street),
      nro: String(e.address_number),
      xBairro: String(e.address_district),
      UF: String(e.address_uf),
      CEP: String(e.address_cep).replace(/\D+/g, ''),
    },
  };
}

export async function simulateHomologationIssue(opts: {
  clinicId: string;
  unitId: string;
  tomador: FiscalTomadorInput | null;
  items: SimulationItemInput[];
  payments?: SimulationPaymentInput[];
}) {
  validateIssueItems(opts.items, 'FISCAL_SIM_INVALID_ITEMS');
  const ctx = await loadUnitEmissionContext(opts.clinicId, opts.unitId);
  const tomador = await resolveFiscalTomador(opts.clinicId, opts.tomador, fiscalTomadorLookup);
  const { catalog, plan, byKey, emitterId } = await planIssueItems({
    clinicId: opts.clinicId,
    ctx,
    tomador,
    items: opts.items,
  });
  const results: Array<Record<string, unknown>> = [];

  const nfseDocs = plan.documents.filter((d) => d.model === 'nfse');
  if (nfseDocs.length > 0) {
    const serie = String(ctx.config?.nfse_serie ?? '');
    const firstNumber = ctx.config
      ? await peekNextDocumentNumber({
          clinicId: opts.clinicId,
          emitterId,
          model: 'nfse',
          serie,
          configNext: ctx.config.nfse_next_number,
        })
      : 0;
    const registry = simRegistry(ctx);
    const { issueNfseHomologationSim } = await import('@petimi/fiscal-engine/nfse');
    for (const [i, doc] of nfseDocs.entries()) {
      const lines: NfseDocumentLine[] = doc.item_keys.map((k) => {
        const { plan: p, input } = byKey.get(k)!;
        return {
          description: p.description,
          quantity: input.quantity,
          grossCents: lineGrossCents(input),
          discountCents: input.discount_cents ?? 0,
          profileVersion: p.resolve.version,
        };
      });
      const dps = resolveNfseDps({
        emitter: ctx.emitter,
        config: ctx.config,
        tomador,
        lines,
        serie,
        nDPS: firstNumber + i,
      });
      const r = await issueNfseHomologationSim({ dps, ...registry });
      results.push({
        model: 'nfse',
        plan_key: doc.key,
        item_keys: doc.item_keys,
        preview_number: String(firstNumber + i),
        total_net_cents: doc.total_net_cents,
        ...r,
        nfseXml: undefined,
      });
    }
  }

  const nfceDoc = plan.documents.find((d) => d.model === 'nfce');
  if (nfceDoc) {
    const allowedCrt = NFCE_CRT_BY_REGIME[String(ctx.emitter.tax_regime)] ?? [];
    const crt = ctx.emitter.crt == null ? '' : String(ctx.emitter.crt);
    if (!crt || !allowedCrt.includes(crt as '1')) {
      throw new FiscalBlockedError(
        'FISCAL_EMITTER_CRT_INVALID',
        `CRT do emitente (${crt || 'ausente'}) não corresponde ao regime ${ctx.emitter.tax_regime}.`,
        ['Cadastre o CRT do emitente coerente com o regime tributário.'],
      );
    }
    if (!ctx.config?.nfce_serie || !/^\d{1,3}$/.test(ctx.config.nfce_serie)) {
      throw new FiscalBlockedError('FISCAL_NFCE_SERIE_MISSING', 'Série de NFC-e não configurada.', [
        'Informe a série de NFC-e na configuração aprovada do emitente.',
      ]);
    }
    const payments = opts.payments ?? [];
    if (payments.length === 0) {
      throw new FiscalBlockedError('FISCAL_NFCE_PAYMENT_REQUIRED', 'Informe a forma de pagamento da NFC-e.', [
        'Selecione a forma de pagamento e o valor pago.',
      ], 400);
    }
    const nNF = await peekNextDocumentNumber({
      clinicId: opts.clinicId,
      emitterId,
      model: 'nfce',
      serie: ctx.config.nfce_serie,
      configNext: ctx.config.nfce_next_number,
    });
    const { issueNfceHomologationSim } = await import('@petimi/fiscal-engine/nfce');
    const r = issueNfceHomologationSim({
      emitCnpj: ctx.emitter.cnpj,
      emitIe: String(ctx.emitter.ie ?? ''),
      cMun: String(ctx.emitter.address_cmun ?? ''),
      crt: crt as '1' | '2' | '3' | '4',
      serie: Number(ctx.config.nfce_serie),
      nNF,
      items: nfceDoc.item_keys.map((k) => {
        const { plan: p, input } = byKey.get(k)!;
        const v = p.resolve.version!;
        return {
          cProd: catalog.get(`product:${input.id}`)?.code || input.id,
          xProd: p.description,
          ncm: String(v.ncm ?? ''),
          cfop: String(v.cfop ?? ''),
          csosn: v.csosn ?? undefined,
          cest: v.cest ?? undefined,
          uCom: 'UN',
          qComMilli: quantityMilli(input.quantity),
          vUnComCents: input.unit_price_cents,
          vDescCents: input.discount_cents ?? 0,
        };
      }),
      payments: payments.map((p) => ({ tPag: p.t_pag, vPagCents: p.amount_cents })),
    });
    results.push({
      ...r,
      model: 'nfce',
      layout_model: r.model,
      plan_key: nfceDoc.key,
      item_keys: nfceDoc.item_keys,
      preview_number: String(nNF),
      total_net_cents: nfceDoc.total_net_cents,
    });
  }

  return {
    clinic_id: opts.clinicId,
    unit_id: opts.unitId,
    fiscal_emitter_id: emitterId,
    numbering: 'preview_not_reserved' as const,
    persistence: 'ephemeral_no_fiscal_tables' as const,
    tomador: { kind: tomador.kind, name: tomador.name, source: tomador.source },
    plan: plan.totals,
    documents: results,
  };
}
