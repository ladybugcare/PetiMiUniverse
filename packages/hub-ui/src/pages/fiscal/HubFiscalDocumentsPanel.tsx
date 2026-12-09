import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { FileText, Loader2, Plus, RefreshCw, Search } from 'lucide-react';
import { getStoredClinicId } from '@petimi/web-core';
import {
  hubFiscalApi,
  isHubFiscalApiUnavailable,
  type HubFiscalDocument,
  type HubFiscalDocumentFilters,
  type HubFiscalEmitter,
  type HubFiscalStatusFilter,
} from '../../api/hubFiscalApi';
import { useAlert } from '../../components/AlertProvider';
import { HubDateField } from '../../components/HubDateField';
import {
  HubSearchableCombobox,
  type HubComboboxOption,
} from '../../components/HubSearchableCombobox';
import HubFiscalDocActionsMenu, { type HubFiscalDocAction } from './HubFiscalDocActionsMenu';
import HubFiscalDocumentDetailDrawer from './HubFiscalDocumentDetailDrawer';
import HubFiscalReasonModal, { CANCEL_REASON_OPTIONS, SUBSTITUTION_REASON_OPTIONS } from './HubFiscalReasonModal';
import {
  fiscalDocumentNumberLabel,
  fiscalLegalStatusLabel,
  fiscalLegalStatusTone,
  fiscalModelLabel,
  fiscalTransmissionLabel,
  formatFiscalCnpj,
  formatFiscalCents,
  formatFiscalDate,
} from './fiscalUiLabels';

type Props = {
  refreshKey?: number;
  onEmitClick?: () => void;
};

type ModelFilter = 'all' | 'nfse' | 'nfce';

const PAGE_SIZE = 50;

const STATUS_CHIPS: ReadonlyArray<readonly [HubFiscalStatusFilter, string]> = [
  ['all', 'Todas'],
  ['authorized', 'Autorizadas'],
  ['pending', 'Pendentes'],
  ['cancelled', 'Canceladas'],
  ['rejected', 'Rejeitadas'],
  ['other', 'Outras'],
];

/** status = situação de exibição do servidor (o legal_status persistido continua disponível). */
function normalizeDoc(raw: HubFiscalDocument): HubFiscalDocument {
  return {
    ...raw,
    status: raw.display_status ?? raw.legal_status ?? raw.status ?? 'draft',
    model: raw.model ?? 'nfse',
    environment: raw.environment ?? 'homologation',
    n_nfse: raw.n_nfse ?? raw.document_number ?? null,
    serie: raw.serie ?? null,
    document_number: raw.document_number ?? null,
    emitter_id: raw.emitter_id ?? raw.fiscal_emitter_id ?? null,
  };
}

function newRequestKey(): string {
  const rnd =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `hub-subst-${rnd}`;
}

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return v;
}

const HubFiscalDocumentsPanel: React.FC<Props> = ({ refreshKey = 0, onEmitClick }) => {
  const clinicId = getStoredClinicId();
  const { showError, showSuccess } = useAlert();
  const [docs, setDocs] = useState<HubFiscalDocument[]>([]);
  const [total, setTotal] = useState(0);
  const [counters, setCounters] = useState<Partial<Record<HubFiscalStatusFilter, number>>>({});
  const [emitters, setEmitters] = useState<HubFiscalEmitter[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [modelFilter, setModelFilter] = useState<ModelFilter>('all');
  const [statusFilter, setStatusFilter] = useState<HubFiscalStatusFilter>('all');
  const [emitterFilter, setEmitterFilter] = useState('all');
  const [periodFrom, setPeriodFrom] = useState('');
  const [periodTo, setPeriodTo] = useState('');
  const [reasonModal, setReasonModal] = useState<{
    kind: 'cancel' | 'substitute';
    documentId: string;
    unitId: string;
    /** Estável enquanto o modal está aberto: reenviar após falha não cria outra substituição. */
    requestKey: string;
  } | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const debouncedSearch = useDebounced(search.trim(), 300);

  const filters = useMemo<HubFiscalDocumentFilters>(
    () => ({
      status: statusFilter,
      model: modelFilter === 'all' ? undefined : modelFilter,
      emitter_id: emitterFilter === 'all' ? undefined : emitterFilter,
      from: periodFrom || undefined,
      to: periodTo || undefined,
      q: debouncedSearch || undefined,
    }),
    [statusFilter, modelFilter, emitterFilter, periodFrom, periodTo, debouncedSearch],
  );
  const hasActiveFilters =
    statusFilter !== 'all' ||
    modelFilter !== 'all' ||
    emitterFilter !== 'all' ||
    !!periodFrom ||
    !!periodTo ||
    !!debouncedSearch;

  const load = useCallback(
    async (offset = 0) => {
      if (!clinicId) return;
      setLoading(true);
      try {
        const [docsRes, emittersRes] = await Promise.all([
          hubFiscalApi.listDocuments(clinicId, filters, { limit: PAGE_SIZE, offset }),
          offset === 0
            ? hubFiscalApi.listEmitters(clinicId).catch((e) => {
                if (isHubFiscalApiUnavailable(e)) return { emitters: [] as HubFiscalEmitter[] };
                throw e;
              })
            : Promise.resolve(null),
        ]);
        const page = (docsRes.documents ?? []).map(normalizeDoc);
        setDocs((prev) => (offset === 0 ? page : [...prev, ...page]));
        setTotal(docsRes.total ?? page.length);
        setCounters(docsRes.counters ?? {});
        if (emittersRes) setEmitters(emittersRes.emitters ?? []);
      } catch (e) {
        if (offset === 0) setDocs([]);
        showError(e instanceof Error ? e.message : 'Falha ao listar documentos.');
      } finally {
        setLoading(false);
      }
    },
    [clinicId, filters, showError],
  );

  useEffect(() => {
    void load(0);
  }, [load, refreshKey]);

  const emitterName = useCallback(
    (d: HubFiscalDocument) => {
      if (d.emitter_legal_name) return d.emitter_legal_name;
      const em = emitters.find((e) => e.id === d.emitter_id);
      return em?.legal_name ?? 'Emitente não identificado';
    },
    [emitters],
  );

  const statusLabel = (d: HubFiscalDocument) => d.display_label ?? fiscalLegalStatusLabel(d.status);

  const run = async (id: string, fn: () => Promise<void>, okMsg: string) => {
    setBusyId(id);
    try {
      await fn();
      showSuccess(okMsg);
      await load(0);
    } catch (e) {
      showError(e instanceof Error ? e.message : 'Falha na ação.');
    } finally {
      setBusyId(null);
    }
  };

  const actionsFor = (d: HubFiscalDocument): HubFiscalDocAction[] => {
    const unitId = d.unit_id ?? null;
    const busy = busyId === d.id || !clinicId;
    const isNfse = d.model === 'nfse';
    const live = isNfse && !!unitId;
    const authorized = d.status === 'authorized';
    const terminal = d.status === 'cancelled' || d.status === 'superseded';
    const eventMissing = terminal && d.has_event_xml === false;
    const resumable = ['unknown_outcome', 'processing', 'draft', 'rejected_unreconciled'].includes(String(d.status));
    const openReason = (kind: 'cancel' | 'substitute') =>
      setReasonModal({ kind, documentId: d.id, unitId: unitId!, requestKey: newRequestKey() });

    return [
      {
        id: 'view',
        label: 'Ver detalhes',
        disabled: busy,
        onSelect: () => setDetailId(d.id),
      },
      {
        id: 'consult',
        label: 'Consultar situação na SEFIN',
        disabled: busy || !live || !d.access_key,
        onSelect: () =>
          void run(d.id, () => hubFiscalApi.consultNfseHomolog(clinicId!, unitId!, d.id).then(() => undefined), 'Consulta concluída.'),
      },
      {
        id: 'recover',
        label: 'Retomar emissão',
        disabled: busy || !live || !resumable,
        onSelect: () =>
          void run(
            d.id,
            () => hubFiscalApi.recoverNfseHomolog(clinicId!, unitId!, d.id).then(() => undefined),
            'Retomada concluída. Confira a situação atualizada.',
          ),
      },
      {
        id: 'recover_event',
        label: 'Recuperar evento',
        disabled: busy || !live || !eventMissing,
        onSelect: () =>
          void run(
            d.id,
            () => hubFiscalApi.recoverNfseEvent(clinicId!, unitId!, d.id).then(() => undefined),
            'XML do evento anexado ao documento.',
          ),
      },
      {
        id: 'xml',
        label: 'Baixar XML',
        disabled: busy || d.has_authorized_xml === false,
        onSelect: () =>
          void run(
            d.id,
            () => hubFiscalApi.downloadDocumentArtifact(clinicId!, d.id, 'xml'),
            'Download do XML iniciado.',
          ),
      },
      {
        id: 'event',
        label: 'Baixar XML do evento',
        disabled: busy || !d.has_event_xml,
        onSelect: () =>
          void run(
            d.id,
            () => hubFiscalApi.downloadDocumentArtifact(clinicId!, d.id, 'event'),
            'Download do XML do evento iniciado.',
          ),
      },
      {
        id: 'danfse',
        label: 'Baixar DANFSe',
        disabled: busy || !isNfse || d.has_authorized_xml === false,
        onSelect: () =>
          void run(
            d.id,
            () => hubFiscalApi.downloadDocumentArtifact(clinicId!, d.id, 'danfse'),
            'Download da DANFSe iniciado.',
          ),
      },
      {
        id: 'substitute',
        label: 'Substituir documento',
        disabled: busy || !live || !authorized || !!d.superseded_by_document_id,
        onSelect: () => openReason('substitute'),
      },
      {
        id: 'cancel',
        label: 'Cancelar documento',
        disabled: busy || !live || !authorized,
        danger: true,
        onSelect: () => openReason('cancel'),
      },
    ];
  };

  return (
    <>
      <div className="hub-servicos__toolbar hub-fiscal__toolbar">
        <div className="hub-servicos__toolbar-row hub-fiscal__toolbar-chips">
          <div className="hub-fiscal__filters" role="group" aria-label="Tipo de documento">
            {(
              [
                ['all', 'Todos'],
                ['nfse', 'NFS-e'],
                ['nfce', 'NFC-e'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={`hub-fiscal__filter-chip${modelFilter === id ? ' hub-fiscal__filter-chip--active' : ''}`}
                aria-pressed={modelFilter === id}
                onClick={() => setModelFilter(id)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="hub-fiscal__filters" role="group" aria-label="Situação">
            {STATUS_CHIPS.map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={`hub-fiscal__filter-chip${statusFilter === id ? ' hub-fiscal__filter-chip--active' : ''}`}
                aria-pressed={statusFilter === id}
                onClick={() => setStatusFilter(id)}
              >
                {label}
                {counters[id] != null ? ` (${counters[id]})` : ''}
              </button>
            ))}
          </div>
        </div>

        <div className="hub-servicos__toolbar-row hub-fiscal__toolbar-fields">
          <div className="hub-fiscal__filter-field hub-fiscal__filter-field--grow">
            <label className="hub-date-field__label" htmlFor="fiscal-docs-search">
              Busca
            </label>
            <div className="hub-fiscal__search">
              <span className="hub-fiscal__search-icon" aria-hidden>
                <Search size={18} strokeWidth={2} />
              </span>
              <input
                id="fiscal-docs-search"
                type="search"
                className="hub-fiscal__search-input"
                placeholder="Número, chave, tomador, CPF ou CNPJ…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label="Buscar documentos fiscais"
              />
            </div>
          </div>

          <div className="hub-fiscal__filter-field hub-fiscal__filter-field--emitter">
            <span className="hub-date-field__label" id="fiscal-docs-emitter-label">
              Emitente
            </span>
            <HubSearchableCombobox
              id="fiscal-docs-emitter"
              options={[
                { value: 'all', label: 'Todos os emitentes' },
                ...emitters.map((em): HubComboboxOption => ({
                  value: em.id,
                  label: `${em.legal_name} (${formatFiscalCnpj(em.cnpj)})`,
                  searchText: em.cnpj,
                })),
              ]}
              value={emitterFilter}
              onChange={setEmitterFilter}
              placeholder="Todos os emitentes"
              searchPlaceholder="Buscar emitente…"
              ariaLabel="Filtrar por emitente"
              clearable={false}
              emptyResultsLabel="Nenhum emitente encontrado"
            />
          </div>

          <div className="hub-fiscal__filter-field">
            <HubDateField
              id="fiscal-docs-from"
              label="De"
              valueIso={periodFrom}
              onChangeIso={setPeriodFrom}
              showTodayButton={false}
            />
          </div>
          <div className="hub-fiscal__filter-field">
            <HubDateField
              id="fiscal-docs-to"
              label="Até"
              valueIso={periodTo}
              onChangeIso={setPeriodTo}
              showTodayButton={false}
            />
          </div>

          <button
            type="button"
            className="hub-fiscal__btn-secondary hub-fiscal__toolbar-refresh"
            onClick={() => void load(0)}
            disabled={loading}
            title="Atualizar lista"
          >
            <RefreshCw size={14} aria-hidden />
            Atualizar
          </button>
        </div>
      </div>

      {loading && docs.length === 0 ? (
        <p className="hub-fiscal__list-item-sub">
          <Loader2 size={14} className="hub-fiscal__spin" aria-hidden /> Carregando documentos…
        </p>
      ) : docs.length === 0 && !hasActiveFilters ? (
        <div className="hub-fiscal__empty">
          <div className="hub-fiscal__empty-icon">
            <FileText size={28} strokeWidth={1.7} aria-hidden />
          </div>
          <h2 className="hub-fiscal__empty-title">Nenhum documento fiscal ainda</h2>
          <p className="hub-fiscal__empty-text">
            Emita uma NFS-e em homologação para começar a acompanhar números, status e downloads
            nesta lista.
          </p>
          {onEmitClick ? (
            <button type="button" className="hub-fiscal__btn-primary" onClick={onEmitClick}>
              <Plus size={16} aria-hidden />
              Emitir documento
            </button>
          ) : null}
        </div>
      ) : docs.length === 0 ? (
        <div className="hub-fiscal__empty">
          <div className="hub-fiscal__empty-icon">
            <Search size={28} strokeWidth={1.7} aria-hidden />
          </div>
          <h2 className="hub-fiscal__empty-title">Nenhum documento neste filtro</h2>
          <p className="hub-fiscal__empty-text">
            Nenhum documento combina com a busca ou os filtros atuais.
          </p>
          <button
            type="button"
            className="hub-fiscal__btn-secondary"
            onClick={() => {
              setSearch('');
              setModelFilter('all');
              setStatusFilter('all');
              setEmitterFilter('all');
              setPeriodFrom('');
              setPeriodTo('');
            }}
          >
            Limpar filtros
          </button>
        </div>
      ) : (
        <>
          <div className="hub-fiscal__table-shell hub-fiscal__table-shell--desktop">
            <table className="hub-clientes__table">
              <thead>
                <tr>
                  <th>Documento</th>
                  <th>Tipo</th>
                  <th>Emitente</th>
                  <th className="hub-servicos__td-money">Valor</th>
                  <th>Data</th>
                  <th>Situação</th>
                  <th className="hub-clientes__th-actions">Ações</th>
                </tr>
              </thead>
              <tbody>
                {docs.map((d) => {
                  const tone = fiscalLegalStatusTone(d.status);
                  const tx = fiscalTransmissionLabel(d.transmission_status);
                  const emitterCnpj = d.emitter_cnpj ?? emitters.find((e) => e.id === d.emitter_id)?.cnpj;
                  return (
                    <tr
                      key={d.id}
                      className="hub-fiscal__row-clickable"
                      onClick={() => setDetailId(d.id)}
                    >
                      <td>
                        <div className="hub-fiscal__doc-cell">
                          <div className="hub-fiscal__doc-icon" aria-hidden>
                            <FileText size={18} strokeWidth={1.75} />
                          </div>
                          <div className="hub-fiscal__doc-text">
                            <div className="hub-fiscal__doc-number">{fiscalDocumentNumberLabel(d)}</div>
                            <div className="hub-fiscal__doc-meta">
                              {d.serie ? `Série ${d.serie}` : 'Homologação'}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td>
                        <span className="hub-fiscal__badge hub-fiscal__badge--neutral">
                          {fiscalModelLabel(d.model)}
                        </span>
                      </td>
                      <td>
                        <div className="hub-fiscal__doc-text">
                          <div className="hub-fiscal__doc-number">{emitterName(d)}</div>
                          {emitterCnpj ? (
                            <div className="hub-fiscal__doc-meta">{formatFiscalCnpj(emitterCnpj)}</div>
                          ) : null}
                        </div>
                      </td>
                      <td className="hub-servicos__td-money">{formatFiscalCents(d.total_net_cents)}</td>
                      <td>{formatFiscalDate(d.issued_at || d.created_at)}</td>
                      <td>
                        <span className={`hub-fiscal__badge hub-fiscal__badge--${tone}`}>
                          {statusLabel(d)}
                        </span>
                        {tx && d.transmission_status === 'unknown_outcome' ? (
                          <div className="hub-fiscal__cell-hint">{tx}</div>
                        ) : null}
                        {d.needs_attention && !(tx && d.transmission_status === 'unknown_outcome') ? (
                          <div className="hub-fiscal__cell-hint">Requer ação — veja Pendências</div>
                        ) : null}
                      </td>
                      <td className="hub-clientes__td-actions" onClick={(e) => e.stopPropagation()}>
                        <HubFiscalDocActionsMenu actions={actionsFor(d)} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="hub-fiscal__mobile-list" aria-label="Lista de documentos fiscais">
            {docs.map((d) => {
              const tone = fiscalLegalStatusTone(d.status);
              return (
                <button
                  key={d.id}
                  type="button"
                  className="hub-fiscal__mobile-card"
                  onClick={() => setDetailId(d.id)}
                >
                  <div className="hub-fiscal__mobile-card-top">
                    <div className="hub-fiscal__doc-cell">
                      <div className="hub-fiscal__doc-icon" aria-hidden>
                        <FileText size={18} strokeWidth={1.75} />
                      </div>
                      <div className="hub-fiscal__doc-text">
                        <div className="hub-fiscal__doc-number">{fiscalDocumentNumberLabel(d)}</div>
                        <div className="hub-fiscal__doc-meta">
                          {fiscalModelLabel(d.model)} · {emitterName(d)}
                        </div>
                      </div>
                    </div>
                    <span className={`hub-fiscal__badge hub-fiscal__badge--${tone}`}>
                      {statusLabel(d)}
                    </span>
                  </div>
                  <div className="hub-fiscal__mobile-card-foot">
                    <span>{formatFiscalDate(d.issued_at || d.created_at)}</span>
                    <span>{formatFiscalCents(d.total_net_cents)}</span>
                  </div>
                </button>
              );
            })}
          </div>

          <div className="hub-fiscal__list-footer">
            <span className="hub-fiscal__list-item-sub">
              Mostrando {docs.length} de {total}
            </span>
            {docs.length < total ? (
              <button
                type="button"
                className="hub-fiscal__btn-secondary"
                disabled={loading}
                onClick={() => void load(docs.length)}
              >
                {loading ? <Loader2 size={14} className="hub-fiscal__spin" aria-hidden /> : null}
                Carregar mais
              </button>
            ) : null}
          </div>
        </>
      )}

      <HubFiscalDocumentDetailDrawer
        open={!!detailId}
        documentId={detailId}
        emitters={emitters}
        onClose={() => setDetailId(null)}
        onChanged={() => void load(0)}
      />

      <HubFiscalReasonModal
        open={!!reasonModal}
        title={reasonModal?.kind === 'cancel' ? 'Cancelar documento' : 'Substituir documento'}
        subtitle={
          reasonModal?.kind === 'cancel'
            ? 'O evento de cancelamento será enviado à SEFIN (homologação).'
            : 'Será emitida uma nova NFS-e com os mesmos dados da original, que passa a constar como substituída.'
        }
        confirmLabel={reasonModal?.kind === 'cancel' ? 'Confirmar cancelamento' : 'Confirmar substituição'}
        options={reasonModal?.kind === 'cancel' ? CANCEL_REASON_OPTIONS : SUBSTITUTION_REASON_OPTIONS}
        textRequired={(code) => reasonModal?.kind === 'cancel' || code === '99'}
        busy={!!reasonModal && busyId === reasonModal.documentId}
        onClose={() => setReasonModal(null)}
        onConfirm={(code, reason) => {
          if (!clinicId || !reasonModal) return;
          const { kind, documentId, unitId, requestKey } = reasonModal;
          void run(
            documentId,
            async () => {
              if (kind === 'cancel') {
                await hubFiscalApi.cancelNfseHomolog(clinicId, unitId, documentId, {
                  reason_code: code as '1' | '2' | '9',
                  reason: reason ?? '',
                });
              } else {
                await hubFiscalApi.substituteNfseHomolog(clinicId, unitId, documentId, {
                  request_key: requestKey,
                  reason_code: code as '01' | '02' | '03' | '04' | '05' | '99',
                  reason,
                });
              }
              setReasonModal(null);
            },
            kind === 'cancel' ? 'Cancelamento registrado.' : 'Substituição enviada.',
          );
        }}
      />
    </>
  );
};

export default HubFiscalDocumentsPanel;
