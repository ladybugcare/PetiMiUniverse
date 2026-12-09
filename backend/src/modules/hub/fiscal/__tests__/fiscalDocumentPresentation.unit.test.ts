import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildPendingItem, buildTimelineItem } from '../fiscalDocumentPresentation';
import { artifactSummaries, parseDocumentListQuery, type FiscalDocumentRow } from '../fiscalDocumentQuery';
import { isFiscalBlockedError } from '../fiscalBlock';

function doc(over: Partial<FiscalDocumentRow>): FiscalDocumentRow {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    clinic_id: 'c',
    unit_id: 'u',
    fiscal_emitter_id: 'e',
    model: 'nfse',
    legal_status: 'authorized',
    transmission_status: 'succeeded',
    event_status: 'none',
    display_status: 'authorized',
    status_group: 'authorized',
    needs_attention: false,
    total_net_cents: 1000,
    created_at: '2026-12-01T12:00:00Z',
    has_event_xml: false,
    ...over,
  } as FiscalDocumentRow;
}

describe('apresentação de documentos fiscais', () => {
  it('substituição legada rejeitada não aparece como "pronta para transmissão"', () => {
    const item = buildTimelineItem(
      doc({
        legal_status: 'prepared',
        transmission_status: 'queued',
        display_status: 'rejected_unreconciled',
        job_status: 'failed_permanent',
        job_last_error: 'sefin_rejected',
      }),
      [],
    );
    assert.equal(item.display_label, 'Rejeitada (registro antigo pendente de conciliação)');
    assert.ok(!JSON.stringify(item).includes('pronto para transmissão'));
    assert.equal(item.events[0].detail, 'sefin_rejected');
  });

  it('cancelamento usa rótulo do evento registrado e sinaliza falta do XML original', () => {
    const withEvent = buildTimelineItem(doc({ legal_status: 'cancelled', display_status: 'cancelled', has_event_xml: true }), [
      { event_type: 'e101101', dh_proc: '2026-12-02T10:00:00-03:00', reason_text: 'Erro na emissão do documento' },
    ]);
    assert.deepEqual(
      withEvent.events.map((e) => e.label),
      ['Cancelada', 'Cancelamento registrado na SEFIN'],
    );
    const legacy = buildTimelineItem(
      doc({ legal_status: 'cancelled', display_status: 'cancelled', event_status: 'cancel_authorized' }),
      [],
    );
    assert.ok(legacy.events.some((e) => e.code === 'event_evidence_missing'));
    assert.ok(!legacy.events.some((e) => /autorizada$/i.test(e.label) && e.label.startsWith('Cancelamento')));
  });

  it('rejeição real mostra cStat e motivo', () => {
    const item = buildTimelineItem(
      doc({ legal_status: 'rejected', display_status: 'rejected', last_cstat: 'E0058', last_xmotivo: 'Alteração não permitida' }),
      [],
    );
    assert.equal(item.events[0].label, 'Rejeitada pela SEFIN');
    assert.equal(item.events[0].detail, 'E0058 — Alteração não permitida');
  });

  it('pendências indicam a ação correta', () => {
    assert.equal(buildPendingItem(doc({ display_status: 'unknown_outcome', legal_status: 'prepared' })).action, 'consult_sefin');
    assert.equal(buildPendingItem(doc({ display_status: 'rejected_unreconciled', legal_status: 'prepared' })).action, 'reconcile');
    assert.equal(buildPendingItem(doc({ display_status: 'superseded', legal_status: 'superseded' })).action, 'recover_event');
    assert.equal(
      buildPendingItem(doc({ display_status: 'processing', legal_status: 'prepared', job_status: 'failed_transient' })).action,
      'retry',
    );
  });
});

describe('parâmetros da listagem', () => {
  it('lê filtros conhecidos, ignora vazios e limita a busca', () => {
    const r = parseDocumentListQuery({ status: 'pending', model: '', q: 'x'.repeat(300), limit: '20', offset: '40', foo: 'bar' });
    assert.deepEqual(r.filters, { status: 'pending', q: 'x'.repeat(120) });
    assert.equal(r.limit, 20);
    assert.equal(r.offset, 40);
  });

  it('recusa filtro repetido e paginação inválida', () => {
    for (const query of [{ status: ['pending', 'authorized'] }, { limit: '-1' }, { offset: 'abc' }]) {
      assert.throws(
        () => parseDocumentListQuery(query),
        (e: unknown) => isFiscalBlockedError(e) && e.code === 'FISCAL_FILTER_INVALID',
      );
    }
  });

  it('detalhe não devolve o conteúdo do artefato', () => {
    const [a] = artifactSummaries([
      { id: '1', artifact_kind: 'authorized_xml', storage_path: `ephemeral:inline-b64:${Buffer.from('<NFSe/>').toString('base64')}`, sha256_hex: 'abc' },
    ]);
    assert.equal(a.storage, 'inline_homolog');
    assert.equal(a.size_bytes, 7);
    assert.ok(!JSON.stringify(a).includes('ephemeral:inline-b64'));
  });
});
