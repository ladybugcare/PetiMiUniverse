import React, { useEffect, useMemo, useState } from 'react';
import { getStoredClinicId } from '@petimi/web-core';
import { Archive, Download, FileText, Loader2 } from 'lucide-react';
import {
  hubFiscalApi,
  isHubFiscalApiUnavailable,
  type HubFiscalDocument,
  type HubFiscalEmitter,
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
  formatFiscalCnpj,
  formatFiscalDate,
} from './fiscalUiLabels';

function normalizeDoc(raw: HubFiscalDocument): HubFiscalDocument {
  return {
    ...raw,
    status: raw.legal_status ?? raw.status ?? 'draft',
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
  const [docs, setDocs] = useState<HubFiscalDocument[]>([]);
  const [emitters, setEmitters] = useState<HubFiscalEmitter[]>([]);
  const [periodFrom, setPeriodFrom] = useState('');
  const [periodTo, setPeriodTo] = useState('');
  const [emitterId, setEmitterId] = useState('all');
  const [model, setModel] = useState<'all' | 'nfse' | 'nfce'>('all');

  useEffect(() => {
    let active = true;
    if (!clinicId) {
      setLoading(false);
      return;
    }
    Promise.all([
      hubFiscalApi.listDocuments(clinicId).catch((e) => {
        if (isHubFiscalApiUnavailable(e)) return { documents: [] as HubFiscalDocument[] };
        throw e;
      }),
      hubFiscalApi.listEmitters(clinicId).catch((e) => {
        if (isHubFiscalApiUnavailable(e)) return { emitters: [] as HubFiscalEmitter[] };
        throw e;
      }),
    ])
      .then(([d, e]) => {
        if (!active) return;
        setDocs((d.documents ?? []).map(normalizeDoc));
        setEmitters(e.emitters ?? []);
      })
      .catch((e: unknown) => {
        if (!active) return;
        setError(e instanceof Error ? e.message : 'Não foi possível carregar o resumo.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [clinicId]);

  const filtered = useMemo(() => {
    const fromTs = periodFrom ? new Date(`${periodFrom}T00:00:00`).getTime() : null;
    const toTs = periodTo ? new Date(`${periodTo}T23:59:59`).getTime() : null;
    return docs.filter((d) => {
      if (model !== 'all' && d.model !== model) return false;
      if (emitterId !== 'all' && d.emitter_id !== emitterId) return false;
      const created = d.created_at;
      if (created && fromTs != null) {
        const t = new Date(created).getTime();
        if (!Number.isNaN(t) && t < fromTs) return false;
      }
      if (created && toTs != null) {
        const t = new Date(created).getTime();
        if (!Number.isNaN(t) && t > toTs) return false;
      }
      return true;
    });
  }, [docs, periodFrom, periodTo, emitterId, model]);

  const summary = useMemo(() => {
    const byModel: Record<string, number> = {};
    const byStatus: Record<string, number> = {};
    for (const d of filtered) {
      const m = fiscalModelLabel(d.model);
      byModel[m] = (byModel[m] ?? 0) + 1;
      const s = fiscalLegalStatusLabel(d.status);
      byStatus[s] = (byStatus[s] ?? 0) + 1;
    }
    return { byModel, byStatus, total: filtered.length };
  }, [filtered]);

  const emitterName = (id?: string | null) => {
    if (!id) return '—';
    return emitters.find((e) => e.id === id)?.legal_name ?? `Emitente ${id.slice(0, 8)}`;
  };

  const onExport = async () => {
    if (!clinicId) {
      setError('Selecione uma clínica para exportar.');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await hubFiscalApi.downloadHomologExportZip(clinicId);
      setNotice(
        'Download iniciado. O pacote contém os documentos de homologação disponíveis neste ambiente.',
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
          Filtros do resumo
        </h2>
        <p className="hub-fiscal__card-desc">
          Os filtros abaixo organizam o resumo na tela. O download gera o pacote completo de
          homologação da clínica (a API ainda não filtra no servidor).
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
            disabled={busy || !clinicId || docs.length === 0}
            onClick={() => void onExport()}
            title={
              docs.length === 0
                ? 'Não há documentos para exportar'
                : 'Baixa o pacote completo de homologação da clínica'
            }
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
                <strong>{summary.total}</strong>
                <span>no filtro atual</span>
              </div>
              <div>
                <strong>{docs.length}</strong>
                <span>no pacote completo</span>
              </div>
              {Object.entries(summary.byModel).map(([k, v]) => (
                <div key={k}>
                  <strong>{v}</strong>
                  <span>{k}</span>
                </div>
              ))}
            </div>

            {summary.total === 0 ? (
              <div className="hub-fiscal__empty hub-fiscal__empty--compact">
                <div className="hub-fiscal__empty-icon">
                  <FileText size={24} strokeWidth={1.7} aria-hidden />
                </div>
                <h3 className="hub-fiscal__empty-title">Nenhum documento neste filtro</h3>
                <p className="hub-fiscal__empty-text">
                  Ajuste período, emitente ou tipo. O download ainda pode incluir outros documentos
                  do ambiente.
                </p>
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
                      <th>Data</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.slice(0, 50).map((d) => {
                      const tone = fiscalLegalStatusTone(d.status);
                      const em = emitters.find((e) => e.id === d.emitter_id);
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
                              <div className="hub-servicos__svc-title">{emitterName(d.emitter_id)}</div>
                              {em?.cnpj ? (
                                <div className="hub-servicos__svc-desc">
                                  {formatFiscalCnpj(em.cnpj)}
                                </div>
                              ) : null}
                            </div>
                          </td>
                          <td>
                            <span className={`hub-fiscal__badge hub-fiscal__badge--${tone}`}>
                              {fiscalLegalStatusLabel(d.status)}
                            </span>
                          </td>
                          <td>{formatFiscalDate(d.created_at)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {filtered.length > 50 ? (
                  <p className="hub-fiscal__list-item-sub" style={{ padding: '8px 12px' }}>
                    Mostrando 50 de {filtered.length} no resumo filtrado.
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
