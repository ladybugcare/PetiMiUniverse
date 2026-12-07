import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { FileText, Loader2, Plus, RefreshCw, Search } from 'lucide-react';
import { getStoredClinicId } from '@petimi/web-core';
import {
  hubFiscalApi,
  isHubFiscalApiUnavailable,
  type HubFiscalDocument,
  type HubFiscalEmitter,
} from '../../api/hubFiscalApi';
import { useAlert } from '../../components/AlertProvider';
import { HubDateField } from '../../components/HubDateField';
import {
  HubSearchableCombobox,
  type HubComboboxOption,
} from '../../components/HubSearchableCombobox';
import HubFiscalDocActionsMenu, { type HubFiscalDocAction } from './HubFiscalDocActionsMenu';
import HubFiscalDocumentDetailDrawer from './HubFiscalDocumentDetailDrawer';
import HubFiscalReasonModal from './HubFiscalReasonModal';
import {
  fiscalDocumentNumberLabel,
  fiscalLegalStatusLabel,
  fiscalLegalStatusTone,
  fiscalModelLabel,
  fiscalTransmissionLabel,
  formatFiscalCnpj,
  formatFiscalDate,
  formatFiscalMoney,
} from './fiscalUiLabels';

type Props = {
  refreshKey?: number;
  onEmitClick?: () => void;
};

type StatusFilter = 'all' | 'authorized' | 'pending' | 'cancelled' | 'other';
type ModelFilter = 'all' | 'nfse' | 'nfce';

function normalizeDoc(raw: HubFiscalDocument): HubFiscalDocument {
  return {
    ...raw,
    id: raw.id,
    status: raw.legal_status ?? raw.status ?? 'draft',
    transmission_status: raw.transmission_status,
    access_key: raw.access_key,
    model: raw.model ?? 'nfse',
    environment: raw.environment ?? 'homologation',
    created_at: raw.created_at,
    n_nfse: raw.n_nfse ?? raw.document_number ?? null,
    serie: raw.serie ?? null,
    document_number: raw.document_number ?? null,
    emitter_id: raw.emitter_id ?? raw.fiscal_emitter_id ?? null,
    tomador_nome: raw.tomador_nome ?? null,
    v_serv: raw.v_serv ?? null,
    issued_at: raw.issued_at ?? raw.created_at ?? null,
  };
}

const HubFiscalDocumentsPanel: React.FC<Props> = ({ refreshKey = 0, onEmitClick }) => {
  const clinicId = getStoredClinicId();
  const { showError, showSuccess } = useAlert();
  const [docs, setDocs] = useState<HubFiscalDocument[]>([]);
  const [emitters, setEmitters] = useState<HubFiscalEmitter[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [modelFilter, setModelFilter] = useState<ModelFilter>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [emitterFilter, setEmitterFilter] = useState('all');
  const [periodFrom, setPeriodFrom] = useState('');
  const [periodTo, setPeriodTo] = useState('');
  const [reasonModal, setReasonModal] = useState<{
    kind: 'cancel' | 'substitute';
    documentId: string;
  } | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!clinicId) return;
    setLoading(true);
    try {
      const [docsRes, emittersRes] = await Promise.all([
        hubFiscalApi.listDocuments(clinicId),
        hubFiscalApi.listEmitters(clinicId).catch((e) => {
          if (isHubFiscalApiUnavailable(e)) return { emitters: [] as HubFiscalEmitter[] };
          throw e;
        }),
      ]);
      setDocs((docsRes.documents ?? []).map(normalizeDoc));
      setEmitters(emittersRes.emitters ?? []);
    } catch (e) {
      if (isHubFiscalApiUnavailable(e)) {
        setDocs([]);
      } else {
        showError(e instanceof Error ? e.message : 'Falha ao listar documentos.');
      }
    } finally {
      setLoading(false);
    }
  }, [clinicId, showError]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const emitterName = useCallback(
    (id?: string | null) => {
      if (!id) return '—';
      const em = emitters.find((e) => e.id === id);
      return em?.legal_name ?? `Emitente ${id.slice(0, 8)}`;
    },
    [emitters],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const fromTs = periodFrom ? new Date(`${periodFrom}T00:00:00`).getTime() : null;
    const toTs = periodTo ? new Date(`${periodTo}T23:59:59`).getTime() : null;

    return docs.filter((d) => {
      if (modelFilter !== 'all' && d.model !== modelFilter) return false;
      if (emitterFilter !== 'all' && d.emitter_id !== emitterFilter) return false;

      const st = (d.status ?? '').toLowerCase();
      if (statusFilter === 'authorized' && st !== 'authorized') return false;
      if (statusFilter === 'cancelled' && st !== 'cancelled' && st !== 'superseded') return false;
      if (
        statusFilter === 'pending' &&
        !['draft', 'pending', 'processing'].includes(st) &&
        d.transmission_status !== 'unknown_outcome'
      ) {
        return false;
      }
      if (
        statusFilter === 'other' &&
        (['authorized', 'cancelled', 'superseded', 'draft', 'pending', 'processing'].includes(st) ||
          d.transmission_status === 'unknown_outcome')
      ) {
        return false;
      }

      const created = d.created_at || d.issued_at;
      if (created && fromTs != null) {
        const t = new Date(created).getTime();
        if (!Number.isNaN(t) && t < fromTs) return false;
      }
      if (created && toTs != null) {
        const t = new Date(created).getTime();
        if (!Number.isNaN(t) && t > toTs) return false;
      }

      if (!q) return true;
      const em = emitters.find((e) => e.id === d.emitter_id);
      const hay = [
        fiscalDocumentNumberLabel(d),
        d.access_key,
        d.id,
        emitterName(d.emitter_id),
        em?.cnpj,
        fiscalModelLabel(d.model),
        fiscalLegalStatusLabel(d.status),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (hay.includes(q)) return true;
      const qDigits = q.replace(/\D/g, '');
      if (qDigits.length >= 3) {
        return hay.replace(/\D/g, '').includes(qDigits);
      }
      return false;
    });
  }, [docs, search, modelFilter, statusFilter, emitterFilter, periodFrom, periodTo, emitterName, emitters]);

  const run = async (id: string, fn: () => Promise<void>, okMsg: string) => {
    setBusyId(id);
    try {
      await fn();
      showSuccess(okMsg);
      await load();
    } catch (e) {
      showError(e instanceof Error ? e.message : 'Falha na ação.');
    } finally {
      setBusyId(null);
    }
  };

  const actionsFor = (d: HubFiscalDocument): HubFiscalDocAction[] => {
    const busy = busyId === d.id || !clinicId;
    const isNfse = d.model === 'nfse';
    const authorized = d.status === 'authorized';
    const terminal = d.status === 'cancelled' || d.status === 'superseded';
    const unknown = d.transmission_status === 'unknown_outcome';

    return [
      {
        id: 'view',
        label: 'Ver detalhes',
        disabled: busy,
        onSelect: () => setDetailId(d.id),
      },
      {
        id: 'consult',
        label: 'Consultar situação',
        disabled: busy || !isNfse,
        onSelect: () =>
          void run(d.id, () => hubFiscalApi.consultNfseHomolog(clinicId!, d.id), 'Consulta concluída.'),
      },
      {
        id: 'recover',
        label: 'Recuperar resultado',
        disabled: busy || !isNfse || authorized || terminal,
        onSelect: () =>
          void run(
            d.id,
            () => hubFiscalApi.recoverNfseHomolog(clinicId!, d.id),
            unknown
              ? 'Recuperação solicitada.'
              : 'Situação atualizada.',
          ),
      },
      {
        id: 'xml',
        label: 'Baixar XML',
        disabled: busy,
        onSelect: () =>
          void run(
            d.id,
            () => hubFiscalApi.downloadDocumentArtifact(clinicId!, d.id, 'xml'),
            'Download do XML iniciado.',
          ),
      },
      {
        id: 'danfse',
        label: 'Baixar DANFSe',
        disabled: busy || !isNfse,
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
        disabled: busy || !isNfse || !authorized,
        onSelect: () => setReasonModal({ kind: 'substitute', documentId: d.id }),
      },
      {
        id: 'cancel',
        label: 'Cancelar documento',
        disabled: busy || !isNfse || !authorized || terminal,
        danger: true,
        onSelect: () => setReasonModal({ kind: 'cancel', documentId: d.id }),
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
            {(
              [
                ['all', 'Todas'],
                ['authorized', 'Autorizadas'],
                ['pending', 'Pendentes'],
                ['cancelled', 'Canceladas'],
                ['other', 'Outras'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={`hub-fiscal__filter-chip${statusFilter === id ? ' hub-fiscal__filter-chip--active' : ''}`}
                aria-pressed={statusFilter === id}
                onClick={() => setStatusFilter(id)}
              >
                {label}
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
                placeholder="Número ou CNPJ do emitente…"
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
            onClick={() => void load()}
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
      ) : docs.length === 0 ? (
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
      ) : filtered.length === 0 ? (
        <div className="hub-fiscal__empty">
          <div className="hub-fiscal__empty-icon">
            <Search size={28} strokeWidth={1.7} aria-hidden />
          </div>
          <h2 className="hub-fiscal__empty-title">Nenhum documento neste filtro</h2>
          <p className="hub-fiscal__empty-text">
            Há {docs.length} documento(s) registrados, mas nenhum combina com a busca ou os filtros
            atuais.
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
                {filtered.map((d) => {
                  const tone = fiscalLegalStatusTone(d.status);
                  const tx = fiscalTransmissionLabel(d.transmission_status);
                  const em = emitters.find((e) => e.id === d.emitter_id);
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
                          <div className="hub-fiscal__doc-number">{emitterName(d.emitter_id)}</div>
                          {em?.cnpj ? (
                            <div className="hub-fiscal__doc-meta">{formatFiscalCnpj(em.cnpj)}</div>
                          ) : null}
                        </div>
                      </td>
                      <td className="hub-servicos__td-money">{formatFiscalMoney(d.v_serv)}</td>
                      <td>{formatFiscalDate(d.issued_at || d.created_at)}</td>
                      <td>
                        <span className={`hub-fiscal__badge hub-fiscal__badge--${tone}`}>
                          {fiscalLegalStatusLabel(d.status)}
                        </span>
                        {tx && d.transmission_status === 'unknown_outcome' ? (
                          <div className="hub-fiscal__cell-hint">{tx}</div>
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
            {filtered.map((d) => {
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
                          {fiscalModelLabel(d.model)} · {emitterName(d.emitter_id)}
                        </div>
                      </div>
                    </div>
                    <span className={`hub-fiscal__badge hub-fiscal__badge--${tone}`}>
                      {fiscalLegalStatusLabel(d.status)}
                    </span>
                  </div>
                  <div className="hub-fiscal__mobile-card-foot">
                    <span>{formatFiscalDate(d.issued_at || d.created_at)}</span>
                    <span>{formatFiscalMoney(d.v_serv)}</span>
                  </div>
                </button>
              );
            })}
          </div>
        </>
      )}

      <HubFiscalDocumentDetailDrawer
        open={!!detailId}
        documentId={detailId}
        emitters={emitters}
        onClose={() => setDetailId(null)}
        onChanged={() => void load()}
      />

      <HubFiscalReasonModal
        open={!!reasonModal}
        title={reasonModal?.kind === 'cancel' ? 'Cancelar documento' : 'Substituir documento'}
        subtitle={
          reasonModal?.kind === 'cancel'
            ? 'O cancelamento será enviado ao ambiente de homologação. Informe o motivo.'
            : 'A substituição gera um novo documento e marca o original como substituído.'
        }
        confirmLabel={reasonModal?.kind === 'cancel' ? 'Confirmar cancelamento' : 'Confirmar substituição'}
        busy={!!reasonModal && busyId === reasonModal.documentId}
        onClose={() => setReasonModal(null)}
        onConfirm={(reason) => {
          if (!clinicId || !reasonModal) return;
          const { kind, documentId } = reasonModal;
          void run(
            documentId,
            () =>
              kind === 'cancel'
                ? hubFiscalApi.cancelNfseHomolog(clinicId, documentId, reason)
                : hubFiscalApi.substituteNfseHomolog(clinicId, documentId, reason),
            kind === 'cancel' ? 'Cancelamento enviado.' : 'Substituição enviada.',
          ).finally(() => setReasonModal(null));
        }}
      />
    </>
  );
};

export default HubFiscalDocumentsPanel;
