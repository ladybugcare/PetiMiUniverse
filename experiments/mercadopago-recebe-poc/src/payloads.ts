import crypto from 'node:crypto';
import { assertNoMarketplaceFee, assertTestAmount, VALOR_PADRAO_TESTE } from './guards.ts';

export type PayerScenario =
  | { kind: 'sem-email' }
  | { kind: 'email-conta-teste'; email: string }
  | { kind: 'email-diferente-do-cadastro'; email: string };

export function newExternalReference(prefix: 'pref' | 'order'): string {
  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 20);
  return `recebe_poc_${prefix}_${id}`;
}

export function formatOffsetDate(date: Date): string {
  const pad = (n: number) => String(Math.floor(Math.abs(n))).padStart(2, '0');
  const offsetMin = -date.getTimezoneOffset();
  const sign = offsetMin >= 0 ? '+' : '-';
  const offset = `${sign}${pad(offsetMin / 60)}:${pad(offsetMin % 60)}`;
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.000${offset}`
  );
}

function payerFor(scenario: PayerScenario): Record<string, string> | undefined {
  if (scenario.kind === 'sem-email') return undefined;
  if (!scenario.email) {
    throw new Error('O cenário com e-mail exige o e-mail da conta de teste.');
  }
  return { email: scenario.email };
}

export function buildPreferencePayload(input: {
  amount?: number;
  externalReference?: string;
  payer: PayerScenario;
  expiresInMinutes?: number;
  excludeBoleto?: boolean;
  notificationUrl?: string;
  now?: Date;
}): Record<string, unknown> {
  const amount = assertTestAmount(input.amount ?? VALOR_PADRAO_TESTE);
  const now = input.now ?? new Date();
  const payload: Record<string, unknown> = {
    items: [
      {
        id: 'recebe-poc',
        title: 'Cobrança de teste PetMi Recebe',
        quantity: 1,
        currency_id: 'BRL',
        unit_price: amount,
      },
    ],
    external_reference: input.externalReference ?? newExternalReference('pref'),
    statement_descriptor: 'PETMI TESTE',
  };

  const payer = payerFor(input.payer);
  if (payer) payload.payer = payer;

  if (input.expiresInMinutes !== undefined) {
    if (input.expiresInMinutes <= 0) throw new Error('A validade precisa ser positiva.');
    payload.expires = true;
    payload.expiration_date_from = formatOffsetDate(now);
    payload.expiration_date_to = formatOffsetDate(
      new Date(now.getTime() + input.expiresInMinutes * 60_000),
    );
  }

  if (input.excludeBoleto) {
    payload.payment_methods = {
      excluded_payment_types: [{ id: 'ticket' }],
    };
  }

  if (input.notificationUrl) payload.notification_url = input.notificationUrl;

  assertNoMarketplaceFee(payload);
  return payload;
}

export function buildPreferenceExpirationUpdate(expiration: Date): Record<string, unknown> {
  return {
    expires: true,
    expiration_date_to: formatOffsetDate(expiration),
  };
}

export function buildOrderPayload(input: {
  amount?: number;
  externalReference?: string;
  payer: PayerScenario;
  expirationTime?: string;
}): Record<string, unknown> {
  const amount = assertTestAmount(input.amount ?? VALOR_PADRAO_TESTE).toFixed(2);
  const payload: Record<string, unknown> = {
    type: 'online',
    processing_mode: 'manual',
    total_amount: amount,
    external_reference: input.externalReference ?? newExternalReference('order'),
    description: 'Cobrança de teste PetMi Recebe',
    items: [
      {
        title: 'Cobrança de teste PetMi Recebe',
        quantity: 1,
        unit_price: amount,
      },
    ],
  };

  const payer = payerFor(input.payer);
  if (payer) payload.payer = payer;
  if (input.expirationTime) payload.expiration_time = input.expirationTime;

  assertNoMarketplaceFee(payload);
  return payload;
}

export function extractFinancialSummary(payment: unknown): Record<string, unknown> {
  if (!payment || typeof payment !== 'object') return {};
  const p = payment as Record<string, unknown>;
  const details = (p.transaction_details ?? {}) as Record<string, unknown>;
  return {
    id: p.id ?? null,
    status: p.status ?? null,
    status_detail: p.status_detail ?? null,
    collector_id: p.collector_id ?? null,
    live_mode: p.live_mode ?? null,
    external_reference: p.external_reference ?? null,
    transaction_amount: p.transaction_amount ?? null,
    transaction_amount_refunded: p.transaction_amount_refunded ?? null,
    payment_method_id: p.payment_method_id ?? null,
    payment_type_id: p.payment_type_id ?? null,
    installments: p.installments ?? null,
    date_approved: p.date_approved ?? null,
    money_release_date: p.money_release_date ?? null,
    money_release_status: p.money_release_status ?? null,
    net_received_amount: details.net_received_amount ?? null,
    total_paid_amount: details.total_paid_amount ?? null,
    fee_details: p.fee_details ?? null,
    charges_details: p.charges_details ?? null,
    payer_email_present: Boolean((p.payer as Record<string, unknown> | undefined)?.email),
  };
}
