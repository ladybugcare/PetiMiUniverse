/**
 * Algoritmo determinístico de descontos e alocação fiscal em CENTAVOS INTEIROS (ADR-F02 / §5).
 *
 * Princípios invioláveis:
 * 1. Representação monetária estritamente em inteiros (`Cents = number`, `Number.isSafeInteger`).
 *    Zero aritmética de ponto flutuante imprecisa e ZERO tolerância genérica de R$ 0,01.
 * 2. Conservação exata de valores em item, documento e recebível/comanda (drift = 0).
 * 3. Descontos de item (nível 1) e descontos de cabeçalho (nível 2) sem dupla aplicação:
 *    `grossCents - itemDiscountCents - headerDiscountCents === netCents`.
 * 4. Distribuição determinística de resíduos via método do maior resto (Hamilton) com
 *    critério de desempate canônico independente da ordem de entrada.
 * 5. Preservação de pagamentos explícitos vinculados a um documento antes de qualquer
 *    rateio proporcional no pool compartilhado.
 * 6. Taxas de cartão nunca reduzem o valor fiscal; troco e saldo em aberto (pagamento parcial)
 *    são representados explicitamente; devoluções geram novo cálculo sobre remanescentes.
 * 7. Regras de mapeamento `tPag` ainda pendentes de parecer contábil são explicitamente
 *    marcadas como `pending_accountant_approval`.
 */

import type { FiscalV1CommercialModel } from './states.js';

export type Cents = number;

export function assertSafeCents(value: number, label = 'valor'): Cents {
  if (!Number.isSafeInteger(value)) {
    throw new Error(`${label} deve ser um inteiro seguro em centavos (recebido: ${value})`);
  }
  return value;
}

export function assertNonNegativeCents(value: number, label = 'valor'): Cents {
  const c = assertSafeCents(value, label);
  if (c < 0) {
    throw new Error(`${label} não pode ser negativo (recebido: ${c})`);
  }
  return c;
}

/**
 * Converte string decimal (ex.: "123.45" ou "123,45") para centavos inteiros exatos
 * sem passar por multiplicação de ponto flutuante.
 */
export function decimalStringToCents(raw: string): Cents {
  const cleaned = raw.trim().replace(',', '.');
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(cleaned)) {
    throw new Error(`Valor decimal inválido para centavos exatos: '${raw}'`);
  }
  const negative = cleaned.startsWith('-');
  const unsigned = negative ? cleaned.slice(1) : cleaned;
  const [intPart, fracPart = ''] = unsigned.split('.');
  const fracPadded = (fracPart + '00').slice(0, 2);
  const cents = Number(intPart) * 100 + Number(fracPadded);
  const signed = negative ? -cents : cents;
  return assertSafeCents(signed, raw);
}

export function centsToDecimalString(cents: Cents): string {
  const c = assertSafeCents(cents, 'cents');
  const sign = c < 0 ? '-' : '';
  const abs = Math.abs(c);
  const intPart = Math.floor(abs / 100);
  const fracPart = String(abs % 100).padStart(2, '0');
  return `${sign}${intPart}.${fracPart}`;
}

export type LargestRemainderBucket = {
  id: string;
  weightCents: Cents;
  sortOrder: number;
  /** Teto opcional (ex.: saldo restante de um documento na alocação de pagamentos). */
  capCents?: Cents;
};

/**
 * Distribui `totalCents` entre os buckets usando aritmética inteira exata (BigInt),
 * método do maior resto e desempate canônico:
 *   1) maior resto fracionário exato (`(total * weight) % totalWeight`)
 *   2) maior peso (`weightCents`)
 *   3) menor `sortOrder`
 *   4) menor `id` (ordem lexicográfica)
 *
 * Garante conservação exata: `sum(result) === totalCents`.
 */
export function allocateCentsLargestRemainder(
  totalCents: Cents,
  buckets: readonly LargestRemainderBucket[],
): Map<string, Cents> {
  assertNonNegativeCents(totalCents, 'totalCents');
  const out = new Map<string, Cents>();
  if (buckets.length === 0) {
    if (totalCents !== 0) {
      throw new Error('Não é possível alocar centavos positivos sem buckets');
    }
    return out;
  }

  for (const b of buckets) {
    assertNonNegativeCents(b.weightCents, `weightCents(${b.id})`);
    if (b.capCents !== undefined) {
      assertNonNegativeCents(b.capCents, `capCents(${b.id})`);
    }
    out.set(b.id, 0);
  }

  if (totalCents === 0) return out;

  const hasCaps = buckets.some((b) => b.capCents !== undefined);
  if (hasCaps) {
    const totalCap = buckets.reduce((acc, b) => acc + (b.capCents ?? totalCents), 0);
    if (totalCap < totalCents) {
      throw new Error(
        `Soma dos tetos (${totalCap}) é menor que o total a alocar (${totalCents})`,
      );
    }
  }

  // Distribuição iterativa quando há tetos (redistribui excedente dos buckets saturados)
  let remaining = totalCents;
  const active = new Map<string, LargestRemainderBucket>();
  for (const b of buckets) {
    const cap = b.capCents ?? totalCents;
    if (cap > 0) active.set(b.id, b);
  }

  while (remaining > 0) {
    const activeList = [...active.values()];
    if (activeList.length === 0) {
      throw new Error(`Sem buckets disponíveis para alocar saldo restante de ${remaining} centavos`);
    }

    const totalWeight = activeList.reduce((acc, b) => acc + BigInt(b.weightCents), 0n);
    const useUniformWeight = totalWeight === 0n;
    const denom = useUniformWeight ? BigInt(activeList.length) : totalWeight;
    const remBig = BigInt(remaining);

    type Entry = {
      bucket: LargestRemainderBucket;
      floorVal: number;
      remainder: bigint;
      effectiveCap: number;
    };

    const entries: Entry[] = activeList.map((bucket) => {
      const w = useUniformWeight ? 1n : BigInt(bucket.weightCents);
      const numerator = remBig * w;
      const floorBig = numerator / denom;
      const remainder = numerator % denom;
      const current = out.get(bucket.id) ?? 0;
      const cap = bucket.capCents !== undefined ? bucket.capCents - current : remaining;
      return {
        bucket,
        floorVal: Number(floorBig),
        remainder,
        effectiveCap: cap,
      };
    });

    // Verifica se algum bucket saturou no teto nesta rodada
    let saturatedAny = false;
    for (const e of entries) {
      if (e.floorVal >= e.effectiveCap) {
        const prev = out.get(e.bucket.id) ?? 0;
        out.set(e.bucket.id, prev + e.effectiveCap);
        remaining -= e.effectiveCap;
        active.delete(e.bucket.id);
        saturatedAny = true;
      }
    }
    if (saturatedAny) continue;

    // Nenhum bucket saturou no floor: aplica floor e distribui os centavos residuais
    let allocatedThisRound = 0;
    for (const e of entries) {
      const prev = out.get(e.bucket.id) ?? 0;
      out.set(e.bucket.id, prev + e.floorVal);
      allocatedThisRound += e.floorVal;
    }

    let leftover = remaining - allocatedThisRound;
    entries.sort((a, b) => {
      if (a.remainder !== b.remainder) return a.remainder > b.remainder ? -1 : 1;
      if (a.bucket.weightCents !== b.bucket.weightCents) {
        return b.bucket.weightCents - a.bucket.weightCents;
      }
      if (a.bucket.sortOrder !== b.bucket.sortOrder) {
        return a.bucket.sortOrder - b.bucket.sortOrder;
      }
      return a.bucket.id < b.bucket.id ? -1 : a.bucket.id > b.bucket.id ? 1 : 0;
    });

    for (const e of entries) {
      if (leftover <= 0) break;
      const prev = out.get(e.bucket.id) ?? 0;
      const maxTotal = e.bucket.capCents ?? totalCents;
      if (prev < maxTotal) {
        out.set(e.bucket.id, prev + 1);
        leftover -= 1;
      }
    }

    remaining = leftover;
    if (remaining > 0) {
      // Remove buckets que atingiram o teto e continua
      for (const e of entries) {
        const cur = out.get(e.bucket.id) ?? 0;
        if (e.bucket.capCents !== undefined && cur >= e.bucket.capCents) {
          active.delete(e.bucket.id);
        }
      }
    }
  }

  return out;
}

export type ReceivableLineFiscalInput = {
  lineId: string;
  sortOrder: number;
  targetModel: FiscalV1CommercialModel;
  /** Valor bruto antes de qualquer desconto (`qty * unitPrice` em centavos). */
  grossCents: Cents;
  /** Valor da linha após desconto explícito do item (`line_total` no recebível). */
  lineTotalAfterItemDiscountCents: Cents;
};

export type FiscalAllocatedLine = {
  lineId: string;
  targetModel: FiscalV1CommercialModel;
  grossCents: Cents;
  itemDiscountCents: Cents;
  headerDiscountCents: Cents;
  totalDiscountCents: Cents;
  netCents: Cents;
};

export type HubPaymentMethod =
  | 'pix'
  | 'cash'
  | 'credit_card'
  | 'debit_card'
  | 'transfer'
  | 'payment_link'
  | 'customer_credit'
  | 'other';

export type PaymentMappingApprovalStatus =
  | 'standard_sefaz'
  | 'pending_accountant_approval';

export type PaymentFiscalInput = {
  paymentId: string;
  paymentDateIso: string;
  createdAtIso: string;
  method: HubPaymentMethod;
  /** Valor efetivo do pagamento (`hub_payments.amount`). Taxas de cartão NÃO abatem este valor. */
  effectiveAmountCents: Cents;
  /** Quando dinheiro, valor entregue pelo cliente. */
  tenderedAmountCents?: Cents | null;
  /** Quando dinheiro, troco devolvido (`tendered - effective`). */
  changeAmountCents?: Cents | null;
  /** Se vinculado explicitamente a um documento (ex.: recebível homogêneo ou vínculo explícito). */
  explicitTargetModel?: FiscalV1CommercialModel | null;
};

export type AllocatedPaymentSlice = {
  paymentId: string;
  targetModel: FiscalV1CommercialModel;
  method: HubPaymentMethod;
  allocatedEffectiveCents: Cents;
  /** `vPag` sugerido para NFC-e (quando dinheiro em recebível 100% NFC-e considera troco). */
  nfceReportedVPagCents: Cents | null;
  nfceReportedVTrocoCents: Cents | null;
  explicitlyBound: boolean;
  tPagCodeCandidate: string | null;
  tPagRuleStatus: PaymentMappingApprovalStatus;
};

export type DocumentFiscalAllocationSummary = {
  targetModel: FiscalV1CommercialModel;
  grossCents: Cents;
  itemDiscountCents: Cents;
  headerDiscountCents: Cents;
  totalDiscountCents: Cents;
  netCents: Cents;
  allocatedPaidCents: Cents;
  unpaidBalanceCents: Cents;
  lines: readonly FiscalAllocatedLine[];
  payments: readonly AllocatedPaymentSlice[];
};

export type ReceivableFiscalAllocationInput = {
  receivableId: string;
  /** `hub_receivables.net_amount_at_sale` em centavos (após desconto de cabeçalho). */
  netReceivableCents: Cents;
  /**
   * Espelho opcional de `hub_receivables.header_discount_applied` (G-03) em centavos.
   * Quando informado, deve coincidir exatamente com `sum(lineTotals) - netReceivableCents`.
   * Fonte canônica pós-faturamento — não recalcular a partir da comanda.
   */
  headerDiscountAppliedCents?: Cents;
  /**
   * G-03: `true` (padrão) = o valor em `headerDiscountAppliedCents` é canônico,
   * inclusive quando zero explícito. `false` = histórico pré-G-03 / desconhecido —
   * **não** interpretar zero como “sem desconto de cabeçalho”.
   */
  headerDiscountAppliedKnown?: boolean;
  /**
   * Quando true, este recebível é complementar (G-03 / `hub_create_complementary_receivable_atomic`).
   * O rateio fiscal trata-o como obrigação própria; a cobertura anti-duplicidade usa os novos line ids.
   */
  isComplementaryReceivable?: boolean;
  parentReceivableId?: string | null;
  lines: readonly ReceivableLineFiscalInput[];
  /** Pagamentos ativos (`status = 'posted'`), líquidos de estornos de linha quando em devolução. */
  payments: readonly PaymentFiscalInput[];
};

export type ReceivableFiscalAllocationResult = {
  receivableId: string;
  isComplementaryReceivable: boolean;
  parentReceivableId: string | null;
  totalGrossCents: Cents;
  totalItemDiscountCents: Cents;
  totalHeaderDiscountCents: Cents;
  /** Igual a `headerDiscountAppliedCents` quando informado (G-03). */
  headerDiscountAppliedCents: Cents;
  /** Espelho de `headerDiscountAppliedKnown` (G-03 histórico). */
  headerDiscountAppliedKnown: boolean;
  totalNetCents: Cents;
  totalPaidAllocatedCents: Cents;
  totalUnpaidBalanceCents: Cents;
  documents: readonly DocumentFiscalAllocationSummary[];
};

const MODEL_ORDER: Record<FiscalV1CommercialModel, number> = {
  nfse: 0,
  nfce: 1,
};

/**
 * Mapeamento de meios de pagamento para NFC-e (`detPag/tPag`).
 * Métodos sujeitos ao parecer contábil (`Q-V1-03`) são marcados explicitamente
 * como `pending_accountant_approval`.
 */
export function inspectNfcePaymentMethodRule(method: HubPaymentMethod): {
  tPagCodeCandidate: string | null;
  ruleStatus: PaymentMappingApprovalStatus;
} {
  switch (method) {
    case 'cash':
      return { tPagCodeCandidate: '01', ruleStatus: 'standard_sefaz' };
    case 'credit_card':
      return { tPagCodeCandidate: '03', ruleStatus: 'standard_sefaz' };
    case 'debit_card':
      return { tPagCodeCandidate: '04', ruleStatus: 'standard_sefaz' };
    case 'pix':
      return { tPagCodeCandidate: '17', ruleStatus: 'standard_sefaz' };
    case 'transfer':
      return { tPagCodeCandidate: '18', ruleStatus: 'standard_sefaz' };
    case 'customer_credit':
      return { tPagCodeCandidate: null, ruleStatus: 'pending_accountant_approval' };
    case 'payment_link':
      return { tPagCodeCandidate: null, ruleStatus: 'pending_accountant_approval' };
    case 'other':
      return { tPagCodeCandidate: null, ruleStatus: 'pending_accountant_approval' };
  }
}

/**
 * Calcula o rateio fiscal completo de um recebível (descontos + separação por documento +
 * alocação determinística de pagamentos) com conservação exata em centavos inteiros.
 */
export function computeReceivableFiscalAllocation(
  input: ReceivableFiscalAllocationInput,
): ReceivableFiscalAllocationResult {
  assertNonNegativeCents(input.netReceivableCents, 'netReceivableCents');
  if (input.lines.length === 0) {
    throw new Error('Recebível sem linhas não pode gerar alocação fiscal');
  }

  // 1. Validação das linhas e cálculo de desconto nível 1 (por item)
  let sumLineTotals = 0;
  let totalGrossCents = 0;
  let totalItemDiscountCents = 0;

  for (const line of input.lines) {
    assertNonNegativeCents(line.grossCents, `grossCents(${line.lineId})`);
    assertNonNegativeCents(
      line.lineTotalAfterItemDiscountCents,
      `lineTotalAfterItemDiscountCents(${line.lineId})`,
    );
    if (line.lineTotalAfterItemDiscountCents > line.grossCents) {
      throw new Error(
        `Linha ${line.lineId}: valor líquido (${line.lineTotalAfterItemDiscountCents}) excede bruto (${line.grossCents})`,
      );
    }
    const itemDisc = line.grossCents - line.lineTotalAfterItemDiscountCents;
    totalGrossCents += line.grossCents;
    totalItemDiscountCents += itemDisc;
    sumLineTotals += line.lineTotalAfterItemDiscountCents;
  }

  if (input.netReceivableCents > sumLineTotals) {
    throw new Error(
      `netReceivableCents (${input.netReceivableCents}) excede a soma das linhas (${sumLineTotals})`,
    );
  }

  // 2. Desconto de cabeçalho (nível 2) sem dupla aplicação
  const headerDiscountAppliedKnown = input.headerDiscountAppliedKnown !== false;
  const totalHeaderDiscountCents = sumLineTotals - input.netReceivableCents;
  if (headerDiscountAppliedKnown && input.headerDiscountAppliedCents !== undefined) {
    assertNonNegativeCents(input.headerDiscountAppliedCents, 'headerDiscountAppliedCents');
    if (input.headerDiscountAppliedCents !== totalHeaderDiscountCents) {
      throw new Error(
        `headerDiscountAppliedCents (${input.headerDiscountAppliedCents}) diverge do derivado das linhas (${totalHeaderDiscountCents}) — usar a coluna canônica G-03 sem recalcular a partir da comanda`,
      );
    }
  }
  if (!headerDiscountAppliedKnown && input.headerDiscountAppliedCents === 0) {
    // Zero com known=false NÃO é “sem desconto” — apenas sinaliza lacuna histórica.
    // O rateio segue o derivado das linhas; consumidores devem tratar known=false na UI/auditoria.
  }

  // Rateio determinístico do desconto de cabeçalho com teto por linha
  const headerDiscByLine = allocateCentsLargestRemainder(
    totalHeaderDiscountCents,
    input.lines.map((l) => ({
      id: l.lineId,
      weightCents: l.lineTotalAfterItemDiscountCents,
      sortOrder: l.sortOrder,
      capCents: l.lineTotalAfterItemDiscountCents,
    })),
  );

  const allocatedLines: FiscalAllocatedLine[] = input.lines
    .map((l) => {
      const itemDiscountCents = l.grossCents - l.lineTotalAfterItemDiscountCents;
      const headerDiscountCents = headerDiscByLine.get(l.lineId) ?? 0;
      const totalDiscountCents = itemDiscountCents + headerDiscountCents;
      const netCents = l.grossCents - totalDiscountCents;
      return {
        lineId: l.lineId,
        targetModel: l.targetModel,
        grossCents: l.grossCents,
        itemDiscountCents,
        headerDiscountCents,
        totalDiscountCents,
        netCents,
      };
    })
    .sort((a, b) => {
      const ma = MODEL_ORDER[a.targetModel];
      const mb = MODEL_ORDER[b.targetModel];
      if (ma !== mb) return ma - mb;
      return a.lineId < b.lineId ? -1 : a.lineId > b.lineId ? 1 : 0;
    });

  // 3. Agrupamento por documento fiscal (NFS-e / NFC-e)
  const docModelsPresent = [...new Set(allocatedLines.map((l) => l.targetModel))].sort(
    (a, b) => MODEL_ORDER[a] - MODEL_ORDER[b],
  );

  const docNetByModel = new Map<FiscalV1CommercialModel, Cents>();
  const docRemainingCap = new Map<FiscalV1CommercialModel, Cents>();
  const docPayments = new Map<FiscalV1CommercialModel, AllocatedPaymentSlice[]>();

  for (const model of docModelsPresent) {
    const net = allocatedLines
      .filter((l) => l.targetModel === model)
      .reduce((acc, l) => acc + l.netCents, 0);
    docNetByModel.set(model, net);
    docRemainingCap.set(model, net);
    docPayments.set(model, []);
  }

  // 4. Ordenação canônica dos pagamentos (determinismo independente da ordem de entrada)
  const orderedPayments = [...input.payments].sort((a, b) => {
    if (a.paymentDateIso !== b.paymentDateIso) {
      return a.paymentDateIso < b.paymentDateIso ? -1 : 1;
    }
    if (a.createdAtIso !== b.createdAtIso) {
      return a.createdAtIso < b.createdAtIso ? -1 : 1;
    }
    return a.paymentId < b.paymentId ? -1 : a.paymentId > b.paymentId ? 1 : 0;
  });

  const totalPaymentsCents = orderedPayments.reduce((acc, p) => {
    assertNonNegativeCents(p.effectiveAmountCents, `effectiveAmountCents(${p.paymentId})`);
    return acc + p.effectiveAmountCents;
  }, 0);

  if (totalPaymentsCents > input.netReceivableCents) {
    throw new Error(
      `Soma dos pagamentos ativos (${totalPaymentsCents}) excede o líquido faturável do recebível (${input.netReceivableCents})`,
    );
  }

  const isSingleDocumentReceivable = docModelsPresent.length === 1;

  // 4a. Primeiro: preservar pagamentos com vínculo explícito (ou recebível homogêneo 100% de 1 modelo)
  const explicitPayments: PaymentFiscalInput[] = [];
  const sharedPoolPayments: PaymentFiscalInput[] = [];

  for (const p of orderedPayments) {
    if (p.explicitTargetModel && docNetByModel.has(p.explicitTargetModel)) {
      explicitPayments.push(p);
    } else if (isSingleDocumentReceivable) {
      explicitPayments.push({ ...p, explicitTargetModel: docModelsPresent[0] });
    } else {
      sharedPoolPayments.push(p);
    }
  }

  const pushSlice = (
    payment: PaymentFiscalInput,
    model: FiscalV1CommercialModel,
    amountCents: Cents,
    explicitlyBound: boolean,
  ) => {
    if (amountCents === 0 && payment.effectiveAmountCents > 0) return;
    const rule = inspectNfcePaymentMethodRule(payment.method);
    let nfceVPag: Cents | null = null;
    let nfceVTroco: Cents | null = null;
    let tPagRuleStatus = rule.ruleStatus;

    if (model === 'nfce') {
      if (payment.method === 'cash' && (payment.changeAmountCents ?? 0) > 0) {
        if (isSingleDocumentReceivable) {
          nfceVTroco = assertNonNegativeCents(payment.changeAmountCents ?? 0, 'changeAmountCents');
          nfceVPag = amountCents + nfceVTroco;
        } else {
          // Venda mista com dinheiro + troco depende de confirmação Q-V1-03
          nfceVPag = amountCents;
          nfceVTroco = 0;
          tPagRuleStatus = 'pending_accountant_approval';
        }
      } else {
        nfceVPag = amountCents;
        nfceVTroco = 0;
      }
    }

    docPayments.get(model)!.push({
      paymentId: payment.paymentId,
      targetModel: model,
      method: payment.method,
      allocatedEffectiveCents: amountCents,
      nfceReportedVPagCents: nfceVPag,
      nfceReportedVTrocoCents: nfceVTroco,
      explicitlyBound,
      tPagCodeCandidate: model === 'nfce' ? rule.tPagCodeCandidate : null,
      tPagRuleStatus: model === 'nfce' ? tPagRuleStatus : 'standard_sefaz',
    });
  };

  for (const p of explicitPayments) {
    const model = p.explicitTargetModel!;
    const cap = docRemainingCap.get(model) ?? 0;
    if (p.effectiveAmountCents > cap) {
      throw new Error(
        `Pagamento explícito ${p.paymentId} (${p.effectiveAmountCents}) excede o saldo disponível do documento ${model} (${cap})`,
      );
    }
    docRemainingCap.set(model, cap - p.effectiveAmountCents);
    pushSlice(p, model, p.effectiveAmountCents, true);
  }

  // 4b. Pool compartilhado: rateio proporcional determinístico respeitando teto restante
  for (const p of sharedPoolPayments) {
    const buckets: LargestRemainderBucket[] = docModelsPresent.map((model) => ({
      id: model,
      weightCents: docNetByModel.get(model) ?? 0,
      sortOrder: MODEL_ORDER[model],
      capCents: docRemainingCap.get(model) ?? 0,
    }));

    const splits = allocateCentsLargestRemainder(p.effectiveAmountCents, buckets);
    for (const model of docModelsPresent) {
      const slice = splits.get(model) ?? 0;
      if (slice > 0) {
        docRemainingCap.set(model, (docRemainingCap.get(model) ?? 0) - slice);
        pushSlice(p, model, slice, false);
      }
    }
  }

  // 5. Consolidar resumo por documento
  const documents: DocumentFiscalAllocationSummary[] = docModelsPresent.map((model) => {
    const lines = allocatedLines.filter((l) => l.targetModel === model);
    const grossCents = lines.reduce((a, l) => a + l.grossCents, 0);
    const itemDiscountCents = lines.reduce((a, l) => a + l.itemDiscountCents, 0);
    const headerDiscountCents = lines.reduce((a, l) => a + l.headerDiscountCents, 0);
    const totalDiscountCents = itemDiscountCents + headerDiscountCents;
    const netCents = lines.reduce((a, l) => a + l.netCents, 0);
    const payments = docPayments.get(model) ?? [];
    const allocatedPaidCents = payments.reduce((a, p) => a + p.allocatedEffectiveCents, 0);
    const unpaidBalanceCents = netCents - allocatedPaidCents;

    return {
      targetModel: model,
      grossCents,
      itemDiscountCents,
      headerDiscountCents,
      totalDiscountCents,
      netCents,
      allocatedPaidCents,
      unpaidBalanceCents,
      lines,
      payments,
    };
  });

  const totalPaidAllocatedCents = documents.reduce((a, d) => a + d.allocatedPaidCents, 0);
  const totalUnpaidBalanceCents = documents.reduce((a, d) => a + d.unpaidBalanceCents, 0);

  return {
    receivableId: input.receivableId,
    isComplementaryReceivable: Boolean(input.isComplementaryReceivable),
    parentReceivableId: input.parentReceivableId ?? null,
    totalGrossCents,
    totalItemDiscountCents,
    totalHeaderDiscountCents,
    headerDiscountAppliedCents: input.headerDiscountAppliedCents ?? totalHeaderDiscountCents,
    headerDiscountAppliedKnown,
    totalNetCents: input.netReceivableCents,
    totalPaidAllocatedCents,
    totalUnpaidBalanceCents,
    documents,
  };
}
