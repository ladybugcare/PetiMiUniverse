/** Rótulos e formatadores da UI fiscal voltados ao cliente (pt-BR). */

export type FiscalLegalStatus =
  | 'draft'
  | 'pending'
  | 'processing'
  | 'prepared'
  | 'authorized'
  | 'rejected'
  | 'cancelled'
  | 'superseded'
  | 'error'
  | string;

export type FiscalBadgeTone = 'ok' | 'pending' | 'blocked' | 'neutral';

export function fiscalModelLabel(model?: string | null): string {
  switch ((model ?? '').toLowerCase()) {
    case 'nfse':
      return 'NFS-e';
    case 'nfce':
      return 'NFC-e';
    case 'nfe':
      return 'NF-e';
    default:
      return model ? String(model).toUpperCase() : 'Documento';
  }
}

export function fiscalLegalStatusLabel(status?: string | null): string {
  switch ((status ?? '').toLowerCase()) {
    case 'draft':
      return 'Rascunho';
    case 'pending':
      return 'Pendente';
    case 'processing':
      return 'Em processamento';
    case 'prepared':
      return 'Preparada';
    case 'authorized':
      return 'Autorizada';
    case 'rejected':
      return 'Rejeitada';
    case 'cancelled':
      return 'Cancelada';
    case 'superseded':
      return 'Substituída';
    case 'error':
      return 'Com erro';
    case 'substitute_authorized':
      return 'Substituição autorizada';
    case 'unknown_outcome':
      return 'Resultado não confirmado';
    case 'rejected_unreconciled':
      return 'Rejeitada (pendente de conciliação)';
    case 'denied':
      return 'Denegada';
    case 'contingency_issued':
      return 'Emitida em contingência';
    case 'externally_validated':
      return 'Validada externamente';
    default:
      return humanizeFiscalCode(status) || 'Indefinida';
  }
}

export function fiscalLegalStatusTone(status?: string | null): FiscalBadgeTone {
  switch ((status ?? '').toLowerCase()) {
    case 'authorized':
    case 'substitute_authorized':
      return 'ok';
    case 'cancelled':
    case 'superseded':
    case 'rejected':
    case 'rejected_unreconciled':
    case 'denied':
    case 'error':
      return 'blocked';
    case 'draft':
    case 'pending':
    case 'processing':
    case 'prepared':
    case 'unknown_outcome':
    case 'contingency_issued':
      return 'pending';
    default:
      return 'neutral';
  }
}

export function fiscalTransmissionLabel(status?: string | null): string | null {
  switch ((status ?? '').toLowerCase()) {
    case 'unknown_outcome':
      return 'Resultado indefinido — consulte ou recupere a situação';
    case 'succeeded':
      return 'Transmitida com sucesso';
    case 'not_started':
      return 'Ainda não transmitida';
    case 'failed':
      return 'Falha na transmissão';
    default:
      return null;
  }
}

/** Converte códigos internos (snake_case / camelCase) em frase legível em pt-BR. */
export function humanizeFiscalCode(code?: string | null): string {
  if (!code) return '';
  const key = String(code).trim().toLowerCase();
  const known: Record<string, string> = {
    authorized: 'Documento autorizado',
    cancelled: 'Documento cancelado',
    canceled: 'Documento cancelado',
    superseded: 'Documento substituído',
    prepared: 'Documento preparado para envio',
    draft: 'Rascunho criado',
    pending: 'Aguardando processamento',
    processing: 'Em processamento',
    rejected: 'Documento rejeitado',
    error: 'Erro no documento',
    unknown_outcome: 'Resultado indefinido no ambiente governamental',
    cancel_unknown: 'Cancelamento com resultado indefinido',
    substitute_unknown: 'Substituição com resultado indefinido',
    substitute_authorized: 'Substituição autorizada',
    none: 'Sem evento adicional',
    transmit_document: 'Envio do documento',
    recover_unknown: 'Recuperação de resultado indefinido',
    transmit_event: 'Envio de evento',
    sync_contingency: 'Sincronização de contingência',
    deliver_customer_artifact: 'Entrega do comprovante ao cliente',
  };
  if (known[key]) return known[key];
  if (/^[a-z0-9]+(?:_[a-z0-9]+)+$/.test(key)) {
    return key
      .split('_')
      .map((w) => {
        const pt: Record<string, string> = {
          substitute: 'substituição',
          authorized: 'autorizada',
          cancelled: 'cancelada',
          canceled: 'cancelada',
          prepared: 'preparada',
          unknown: 'indefinido',
          outcome: 'resultado',
          cancel: 'cancelamento',
          document: 'documento',
          event: 'evento',
          failed: 'falhou',
          transient: 'temporária',
          permanent: 'permanente',
        };
        return pt[w] ?? w;
      })
      .join(' ')
      .replace(/^./, (c) => c.toUpperCase());
  }
  return String(code);
}

export function fiscalEventCodeLabel(code?: string | null): string {
  return humanizeFiscalCode(code) || 'Evento registrado';
}

export function fiscalEligibilityLabel(
  status: 'eligible' | 'requires_review' | 'blocked',
): { label: string; tone: FiscalBadgeTone } {
  switch (status) {
    case 'eligible':
      return { label: 'Apta para NFC-e', tone: 'ok' };
    case 'requires_review':
      return { label: 'Requer revisão', tone: 'pending' };
    case 'blocked':
      return { label: 'Bloqueada', tone: 'blocked' };
  }
}

/** Dependências contábeis: título amigável + como será resolvido. */
export function fiscalAccountingDecisionCopy(code: string, fallbackTopic: string): {
  title: string;
  howResolved: string;
} {
  switch (code) {
    case 'Q9':
      return {
        title: 'Consumo clínico e taxas de atendimento',
        howResolved:
          'O contador define se esses itens entram na NFS-e como serviço ou ficam fora da base de cálculo. Até a validação, o Hub não emite automaticamente consumo clínico nem taxas.',
      };
    case 'Q11_QV1_04':
      return {
        title: 'Pacotes, valores antecipados e saídas pendentes',
        howResolved:
          'O contador valida quando a obrigação fiscal nasce (na venda do pacote, no uso ou na saída). Enquanto isso, esses casos não geram documento automático pelo Caixa.',
      };
    case 'QV1_03':
      return {
        title: 'Formas de pagamento especiais e troco em venda mista',
        howResolved:
          'O contador mapeia crédito do cliente, link de pagamento e outras formas para o código oficial da NFC-e. Até lá, vendas com essas formas ficam sem regra definitiva de pagamento.',
      };
    case 'PORTARIA_SRE_20_2026':
      return {
        title: 'Códigos de produto e reforma tributária (IBS/CBS)',
        howResolved:
          'O contador define NCM, CEST, CFOP e o enquadramento PIS/COFINS e IBS/CBS. Sem esse parecer, a configuração de NFC-e de produtos permanece bloqueada.',
      };
    default:
      return {
        title: humanizeFiscalCode(fallbackTopic) || fallbackTopic,
        howResolved:
          'O contador responsável valida a regra e registra o parecer. Depois disso, a equipe PetMi libera o enquadramento no Hub.',
      };
  }
}

export function formatFiscalDate(value?: string | null): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatFiscalDateOnly(value?: string | null): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleDateString('pt-BR');
}

export function formatFiscalCnpj(raw?: string | null): string {
  const d = normalizeFiscalTaxId(raw);
  if (d.length !== 14) return raw || '—';
  return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`;
}

/** CPF/CNPJ sem pontuação, em maiúsculas (CNPJ pode ser alfanumérico). */
export function normalizeFiscalTaxId(raw?: string | null): string {
  return String(raw ?? '').replace(/[^0-9A-Za-z]/g, '').toUpperCase();
}

function cnpjMod11(base: string): number {
  let sum = 0;
  let weight = 2;
  for (let i = base.length - 1; i >= 0; i -= 1) {
    sum += (base.charCodeAt(i) - 48) * weight;
    weight = weight === 9 ? 2 : weight + 1;
  }
  const rest = sum % 11;
  return rest < 2 ? 0 : 11 - rest;
}

/** Mesmo algoritmo do backend: CPF com DV; CNPJ numérico ou alfanumérico (12 [0-9A-Z] + 2 DV). */
export function fiscalTaxIdKind(raw?: string | null): 'cpf' | 'cnpj' | null {
  const v = normalizeFiscalTaxId(raw);
  if (/^\d{11}$/.test(v)) {
    if (/^(\d)\1{10}$/.test(v)) return null;
    const dv = (len: number) => {
      let sum = 0;
      for (let i = 0; i < len; i += 1) sum += Number(v[i]) * (len + 1 - i);
      const rest = (sum * 10) % 11;
      return rest === 10 ? 0 : rest;
    };
    return dv(9) === Number(v[9]) && dv(10) === Number(v[10]) ? 'cpf' : null;
  }
  if (/^[0-9A-Z]{12}\d{2}$/.test(v) && !/^(\d)\1{13}$/.test(v)) {
    const first = cnpjMod11(v.slice(0, 12));
    const second = cnpjMod11(v.slice(0, 12) + String(first));
    return `${first}${second}` === v.slice(12) ? 'cnpj' : null;
  }
  return null;
}

/** Máscara de digitação para CPF (11 dígitos) ou CNPJ (14 posições, aceita letras). */
export function formatFiscalTaxIdInput(raw: string): string {
  const v = normalizeFiscalTaxId(raw).slice(0, 14);
  if (/^\d{0,11}$/.test(v)) {
    return v
      .replace(/^(\d{3})(\d)/, '$1.$2')
      .replace(/^(\d{3})\.(\d{3})(\d)/, '$1.$2.$3')
      .replace(/\.(\d{3})(\d{1,2})$/, '.$1-$2');
  }
  const cuts: Array<[number, string]> = [[2, '.'], [5, '.'], [8, '/'], [12, '-']];
  let out = '';
  let from = 0;
  for (const [at, sep] of cuts) {
    if (v.length <= at) break;
    out += v.slice(from, at) + sep;
    from = at;
  }
  return out + v.slice(from);
}

export const FISCAL_TAX_REGIME_OPTIONS: ReadonlyArray<{ value: 'simples_me_epp' | 'simples_mei' | 'normal' | 'unknown'; label: string }> = [
  { value: 'unknown', label: 'Não informado' },
  { value: 'simples_me_epp', label: 'Simples Nacional — ME/EPP' },
  { value: 'simples_mei', label: 'Simples Nacional — MEI' },
  { value: 'normal', label: 'Lucro presumido ou real (não optante)' },
];

export const FISCAL_CRT_OPTIONS: ReadonlyArray<{ value: 1 | 2 | 3 | 4; label: string }> = [
  { value: 1, label: '1 — Simples Nacional' },
  { value: 2, label: '2 — Simples Nacional, excesso de sublimite' },
  { value: 3, label: '3 — Regime normal' },
  { value: 4, label: '4 — Simples Nacional, MEI' },
];

export function fiscalTaxRegimeLabel(value?: string | null): string {
  return FISCAL_TAX_REGIME_OPTIONS.find((o) => o.value === value)?.label ?? 'Não informado';
}

export function formatFiscalMoney(value?: string | number | null): string {
  if (value == null || value === '') return '—';
  const n = typeof value === 'number' ? value : Number(String(value).replace(',', '.'));
  if (!Number.isFinite(n)) return String(value);
  return n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

export function formatFiscalCents(cents?: number | string | null): string {
  if (cents == null || cents === '') return '—';
  const n = Number(cents);
  if (!Number.isFinite(n)) return '—';
  return formatFiscalMoney(n / 100);
}

export function fiscalDocumentNumberLabel(doc: {
  document_number?: string | null;
  n_nfse?: string | null;
  serie?: string | null;
  access_key?: string | null;
  id?: string;
}): string {
  const number = doc.document_number || doc.n_nfse;
  if (number && doc.serie) return `${doc.serie}/${number}`;
  if (number) return String(number);
  if (doc.access_key) return `Chave …${String(doc.access_key).slice(-8)}`;
  return doc.id ? `Ref. ${doc.id.slice(0, 8)}` : '—';
}

export function digitsOnly(v: string): string {
  return v.replace(/\D/g, '');
}
