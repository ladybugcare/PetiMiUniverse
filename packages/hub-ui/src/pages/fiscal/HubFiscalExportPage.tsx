import React, { useEffect, useMemo, useState } from 'react';
import { getStoredClinicId } from '@petimi/web-core';
import { Archive, Download, FileText, Loader2 } from 'lucide-react';
import {
  hubFiscalApi,
  isHubFiscalApiUnavailable,
  type HubFiscalDocument,
  type HubFiscalDocumentFilters,
  type HubFiscalEmitter,
  type HubFiscalListDocumentsResponse,
} from '../../api/hubFiscalApi';
import { HubDateField } from '../../components/HubDateField';
import {
  HubSearchableCombobox,
  type HubComboboxOption,
} from '../../components/HubSearchableCombobox';
import {
  fiscalDocumentNumberLabel,
  fiscalLegalStatusLabel,
  fiscalLegalStatusTone,
  fiscalModelLabel,
  formatFiscalCents,
  formatFiscalCnpj,
  formatFiscalDate,
} from './fiscalUiLabels';

const PREVIEW_LIMIT = 50;

function normalizeDoc(raw: HubFiscalDocument): HubFiscalDocument {
  return {
    ...raw,
    status: raw.display_status ?? raw.legal_status ?? raw.status ?? 'draft',
    model: raw.model ?? 'nfse',
    n_nfse: raw.n_nfse ?? raw.document_number ?? null,
    serie: raw.serie ?? null,
    document_number: raw.document_number ?? null,
    emitter_id: raw.emitter_id ?? raw.fiscal_emitter_id ?? null,
    created_at: raw.created_at,
  };
}

const HubFiscalExportPage: React.FC = () => {
  const clinicId = getStoredClinicId();
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [listing, setListing] = useState<HubFiscalListDocumentsResponse | null>(null);
  const [emitters, setEmitters] = useState<HubFiscalEmitter[]>([]);
  const [periodFrom, setPeriodFrom] = useState('');
  const [periodTo, setPeriodTo] = useState('');
  const [emitterId, setEmitterId] = useState('all');
  const [model, setModel] = useState<'all' | 'nfse' | 'nfce'>('all');

  const filters = useMemo<HubFiscalDocumentFilters>(
    () => ({
      model: model === 'all' ? undefined : model,
      emitter_id: emitterId === 'all' ? undefined : emitterId,
      from: periodFrom || undefined,
      to: periodTo || undefined,
    }),
    [model, emitterId, periodFrom, periodTo],
  );

  useEffect(() => {
    let active = true;
    if (!clinicId) return;
    hubFiscalApi
      .listEmitters(clinicId)
      .then((e) => {
        if (active) setEmitters(e.emitters ?? []);
      })
      .catch((e) => {
        if (active && !isHubFiscalApiUnavailable(e)) {
          setError(e instanceof Error ? e.message : 'Não foi possível carregar os emitentes.');
        }
      });
    return () => {
      active = false;
    };
  }, [clinicId]);

  useEffect(() => {
    let active = true;
    if (!clinicId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    hubFiscalApi
      .listDocuments(clinicId, filters, { limit: PREVIEW_LIMIT, offset: 0 })
      .then((res) => {
        if (active) setListing({ ...res, documents: res.documents.map(normalizeDoc) });
      })
      .catch((e: unknown) => {
        if (!active) return;
        setListing(null);
        setError(e instanceof Error ? e.message : 'Não foi possível carregar o resumo.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [clinicId, filters]);

  const docs = listing?.documents ?? [];
  const total = listing?.total ?? docs.length;
  const summary = useMemo(() => {
    const c = listing?.counters;
    const rows: Array<[string, number]> = [
      ['Autorizadas', c?.authorized ?? 0],
      ['Pendentes', c?.pending ?? 0],
      ['Canceladas/substituídas', c?.cancelled ?? 0],
      ['Rejeitadas', c?.rejected ?? 0],
    ];
    return rows.filter(([, v]) => v > 0);
  }, [listing]);

  const emitterName = (d: HubFiscalDocument) =>
    d.emitter_legal_name ?? emitters.find((e) => e.id === d.emitter_id)?.legal_name ?? 'Emitente não identificado';

  const onExport = async () => {
    if (!clinicId) {
      setError('Selecione uma clínica para exportar.');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await hubFiscalApi.downloadHomologExportZip(clinicId, filters);
      setNotice(
        `Download iniciado com ${total} documento(s) do filtro atual (XML, eventos e DANFSe quando disponíveis).`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não foi possível gerar a exportação.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="hub-fiscal__page">
      <div className="hub-fiscal__header">
        <p className="hub-fiscal__subtitle hub-fiscal__subtitle--lead">
          Revise o conteúdo e baixe o pacote de homologação para a contabilidade. Este pacote não
          substitui a retenção fiscal de produção.
        </p>
      </div>

      <section className="hub-fiscal__card">
        <h2 className="hub-fiscal__card-title">
          <Archive size={18} strokeWidth={1.8} aria-hidden />
          Filtros da exportação
        </h2>
        <p className="hub-fiscal__card-desc">
          O pacote baixado contém exatamente os documentos deste filtro. O manifesto do ZIP registra
          os filtros e indica quando a DANFSe não pôde ser gerada.
        </p>

        <div className="hub-servicos__toolbar-row hub-fiscal__toolbar-fields">
          <div className="hub-fiscal__filter-field">
            <HubDateField
              id="fiscal-export-from"
              label="De"
              valueIso={periodFrom}
              onChangeIso={setPeriodFrom}
              showTodayButton={false}
            />
          </div>
          <div className="hub-fiscal__filter-field">
            <HubDateField
              id="fiscal-export-to"
              label="Até"
              valueIso={periodTo}
              onChangeIso={setPeriodTo}
              showTodayButton={false}
            />
          </div>
          <div className="hub-fiscal__filter-field hub-fiscal__filter-field--emitter">
            <span className="hub-date-field__label">Emitente</span>
            <HubSearchableCombobox
              id="fiscal-export-emitter"
              options={[
                { value: 'all', label: 'Todos os emitentes' },
                ...emitters.map((em): HubComboboxOption => ({
                  value: em.id,
                  label: `${em.legal_name} (${formatFiscalCnpj(em.cnpj)})`,
                  searchText: em.cnpj,
                })),
              ]}
              value={emitterId}
              onChange={setEmitterId}
              placeholder="Todos os emitentes"
              searchPlaceholder="Buscar emitente…"
              ariaLabel="Filtrar por emitente"
              clearable={false}
              emptyResultsLabel="Nenhum emitente encontrado"
            />
          </div>
          <div className="hub-fiscal__filter-field">
            <span className="hub-date-field__label">Tipo</span>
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
                  className={`hub-fiscal__filter-chip${model === id ? ' hub-fiscal__filter-chip--active' : ''}`}
                  aria-pressed={model === id}
                  onClick={() => setModel(id)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>

      <section className="hub-fiscal__card">
        <div className="hub-fiscal__card-head">
          <h2 className="hub-fiscal__card-title">Documentos no resumo</h2>
          <button
            type="button"
            className="hub-fiscal__btn-primary"
            disabled={busy || loading || !clinicId || total === 0}
            onClick={() => void onExport()}
            title={total === 0 ? 'Não há documentos neste filtro' : 'Baixa o pacote dos documentos filtrados'}
          >
            {busy ? (
              <Loader2 size={14} className="hub-fiscal__spin" aria-hidden />
            ) : (
              <Download size={14} aria-hidden />
            )}
            {busy ? ' Gerando…' : ' Baixar pacote'}
          </button>
        </div>

        {loading ? (
          <p className="hub-fiscal__list-item-sub">
            <Loader2 size={14} className="hub-fiscal__spin" aria-hidden /> Carregando documentos…
          </p>
        ) : (
          <>
            <div className="hub-fiscal__export-summary">
              <div>
                <strong>{total}</strong>
                <span>no pacote</span>
              </div>
              <div>
                <strong>{formatFiscalCents(listing?.total_net_cents ?? 0)}</strong>
                <span>valor líquido</span>
              </div>
              {summary.map(([k, v]) => (
                <div key={k}>
                  <strong>{v}</strong>
                  <span>{k}</span>
                </div>
              ))}
            </div>

            {total === 0 ? (
              <div className="hub-fiscal__empty hub-fiscal__empty--compact">
                <div className="hub-fiscal__empty-icon">
                  <FileText size={24} strokeWidth={1.7} aria-hidden />
                </div>
                <h3 className="hub-fiscal__empty-title">Nenhum documento neste filtro</h3>
                <p className="hub-fiscal__empty-text">Ajuste período, emitente ou tipo.</p>
              </div>
            ) : (
              <div className="hub-fiscal__table-shell">
                <table className="hub-clientes__table">
                  <thead>
                    <tr>
                      <th>Documento</th>
                      <th>Tipo</th>
                      <th>Emitente</th>
                      <th>Situação</th>
                      <th className="hub-servicos__td-money">Valor</th>
                      <th>Data</th>
                    </tr>
                  </thead>
                  <tbody>
                    {docs.map((d) => {
                      const tone = fiscalLegalStatusTone(d.status);
                      const cnpj = d.emitter_cnpj ?? emitters.find((e) => e.id === d.emitter_id)?.cnpj;
                      return (
                        <tr key={d.id}>
                          <td>
                            <div className="hub-fiscal__doc-cell">
                              <div className="hub-fiscal__doc-text">
                                <div className="hub-fiscal__doc-number">
                                  {fiscalDocumentNumberLabel(d)}
                                </div>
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
                            <div className="hub-servicos__metric-card__text">
                              <div className="hub-servicos__svc-title">{emitterName(d)}</div>
                              {cnpj ? (
                                <div className="hub-servicos__svc-desc">{formatFiscalCnpj(cnpj)}</div>
                              ) : null}
                            </div>
                          </td>
                          <td>
                            <span className={`hub-fiscal__badge hub-fiscal__badge--${tone}`}>
                              {d.display_label ?? fiscalLegalStatusLabel(d.status)}
                            </span>
                          </td>
                          <td className="hub-servicos__td-money">{formatFiscalCents(d.total_net_cents)}</td>
                          <td>{formatFiscalDate(d.created_at)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {total > docs.length ? (
                  <p className="hub-fiscal__list-item-sub" style={{ padding: '8px 12px' }}>
                    Prévia com {docs.length} de {total}; o pacote inclui todos os {total}.
                  </p>
                ) : null}
              </div>
            )}
          </>
        )}

        {error ? (
          <p className="hub-fiscal__form-error" role="alert">
            {error}
          </p>
        ) : null}
        {notice ? <p className="hub-fiscal__list-item-sub">{notice}</p> : null}
      </section>
    </div>
  );
};

export default HubFiscalExportPage;
