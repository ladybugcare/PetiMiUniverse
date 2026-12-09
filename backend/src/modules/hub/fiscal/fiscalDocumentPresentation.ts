/**
 * Rótulos e itens de leitura (eventos e pendências) derivados da view fiscal_documents_overview
 * e de fiscal_document_events. Só leitura: nada aqui altera status persistido.
 */

import type { FiscalDocumentRow } from './fiscalDocumentQuery';

const DISPLAY_STATUS_LABELS: Record<string, string> = {
  draft: 'Rascunho',
  processing: 'Em processamento',
  unknown_outcome: 'Resultado não confirmado pela SEFIN',
  rejected_unreconciled: 'Rejeitada (registro antigo pendente de conciliação)',
  authorized: 'Autorizada',
  rejected: 'Rejeitada pela SEFIN',
  denied: 'Denegada',
  contingency_issued: 'Emitida em contingência',
  cancelled: 'Cancelada',
  superseded: 'Substituída',
  externally_validated: 'Validada externamente',
};

const EVENT_LABELS: Record<string, string> = {
  e101101: 'Cancelamento registrado na SEFIN',
  e105102: 'Cancelamento por substituição registrado na SEFIN',
};

const EVENT_STATUS_LABELS: Record<string, string> = {
  cancel_queued: 'Cancelamento aguardando envio',
  cancel_transmitting: 'Cancelamento em envio',
  cancel_unknown: 'Cancelamento sem confirmação da SEFIN',
  cancel_rejected: 'Cancelamento recusado pela SEFIN',
  substitute_queued: 'Substituição aguardando envio',
  substitute_transmitting: 'Substituição em envio',
  substitute_unknown: 'Substituição sem confirmação da SEFIN',
  substitute_rejected: 'Substituição recusada pela SEFIN',
};

export function displayStatusLabel(displayStatus: string): string {
  return DISPLAY_STATUS_LABELS[displayStatus] ?? 'Situação não reconhecida';
}

export function eventTypeLabel(eventType: string): string {
  return EVENT_LABELS[eventType] ?? 'Evento fiscal';
}

type EventRow = Record<string, unknown>;

export type TimelineEntry = { code: string; label: string; at: string | null; detail?: string | null };

function rejectionDetail(doc: FiscalDocumentRow): string | null {
  const cStat = doc.last_cstat ? String(doc.last_cstat) : '';
  const motivo = doc.last_xmotivo ? String(doc.last_xmotivo) : '';
  const jobError = doc.job_last_error ? String(doc.job_last_error) : '';
  if (cStat || motivo) return [cStat, motivo].filter(Boolean).join(' — ');
  return jobError || null;
}

/** Linha do tempo de um documento: situação atual + eventos registrados com XML. */
export function buildTimelineItem(doc: FiscalDocumentRow, events: EventRow[]) {
  const entries: TimelineEntry[] = [
    {
      code: `status:${doc.display_status}`,
      label: displayStatusLabel(doc.display_status),
      at: String(doc.updated_at ?? doc.created_at ?? '') || null,
      detail: ['rejected', 'denied', 'rejected_unreconciled'].includes(doc.display_status) ? rejectionDetail(doc) : null,
    },
  ];
  for (const ev of events) {
    const type = String(ev.event_type ?? '');
    entries.push({
      code: `event:${type}`,
      label: eventTypeLabel(type),
      at: ev.dh_proc ? String(ev.dh_proc) : ev.created_at ? String(ev.created_at) : null,
      detail: ev.reason_text ? String(ev.reason_text) : null,
    });
  }
  const eventStatus = String(doc.event_status ?? 'none');
  if (EVENT_STATUS_LABELS[eventStatus]) {
    entries.push({ code: `event_status:${eventStatus}`, label: EVENT_STATUS_LABELS[eventStatus], at: null });
  }
  if (['cancelled', 'superseded'].includes(doc.legal_status) && doc.has_event_xml !== true) {
    entries.push({
      code: 'event_evidence_missing',
      label: 'Evento sem o XML original da SEFIN',
      at: null,
      detail: 'Use "Recuperar evento" para anexar a evidência.',
    });
  }
  return {
    document_id: doc.id,
    unit_id: doc.unit_id,
    model: doc.model,
    serie: doc.serie ?? null,
    document_number: doc.document_number ?? null,
    access_key: doc.access_key ?? null,
    display_status: doc.display_status,
    display_label: displayStatusLabel(doc.display_status),
    legal_status: doc.legal_status,
    transmission_status: doc.transmission_status,
    event_status: eventStatus,
    supersedes_document_id: doc.supersedes_document_id ?? null,
    superseded_by_document_id: doc.superseded_by_document_id ?? null,
    total_net_cents: doc.total_net_cents,
    created_at: doc.created_at,
    updated_at: doc.updated_at ?? null,
    events: entries,
  };
}

export type PendingAction = 'consult_sefin' | 'retry' | 'recover_event' | 'reconcile' | 'review_rejection' | 'wait';

/** Pendência acionável de um documento (só para status_group pendente ou needs_attention). */
export function buildPendingItem(doc: FiscalDocumentRow) {
  let reason: string;
  let action: PendingAction;
  if (doc.display_status === 'unknown_outcome') {
    reason = 'A SEFIN não confirmou o resultado do envio.';
    action = 'consult_sefin';
  } else if (doc.display_status === 'rejected_unreconciled') {
    reason = 'Registro antigo rejeitado na SEFIN e ainda marcado como preparado.';
    action = 'reconcile';
  } else if (['cancelled', 'superseded'].includes(doc.legal_status) && doc.has_event_xml !== true) {
    reason = 'Falta o XML original do evento na SEFIN.';
    action = 'recover_event';
  } else if (String(doc.event_status).endsWith('_unknown')) {
    reason = EVENT_STATUS_LABELS[String(doc.event_status)] ?? 'Evento sem confirmação.';
    action = 'recover_event';
  } else if (doc.display_status === 'processing' && ['failed_transient', 'pending'].includes(String(doc.job_status))) {
    reason = 'Envio interrompido; a retomada consulta a SEFIN antes de reenviar.';
    action = 'retry';
  } else if (doc.display_status === 'processing') {
    reason = 'Documento em processamento.';
    action = 'wait';
  } else {
    reason = displayStatusLabel(doc.display_status);
    action = 'review_rejection';
  }
  return {
    document_id: doc.id,
    unit_id: doc.unit_id,
    model: doc.model,
    serie: doc.serie ?? null,
    document_number: doc.document_number ?? null,
    display_status: doc.display_status,
    display_label: displayStatusLabel(doc.display_status),
    legal_status: doc.legal_status,
    transmission_status: doc.transmission_status,
    event_status: doc.event_status,
    job_status: doc.job_status ?? null,
    detail: rejectionDetail(doc),
    reason,
    action,
    total_net_cents: doc.total_net_cents,
    updated_at: doc.updated_at ?? doc.created_at,
  };
}
