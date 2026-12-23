import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CircleDollarSign, ListOrdered, Receipt, ShoppingBag } from 'lucide-react';
import {
  hubFinancialApi,
  type HubFinanceSalesDetailReport,
} from '../../api/hubFinancialApi';
import { useAlert } from '../../components/AlertProvider';
import { HubLoading, HubRefreshingBanner } from '../../components/HubLoading';
import { useKeepContentLoad } from '../../hooks/useKeepContentLoad';
import { HubRelatoriosExportButton } from './HubRelatoriosExportButton';
import { HubRelatoriosEmpty } from './HubRelatoriosEmpty';
import { makeReportExporters } from './hubRelatoriosExport';
import { receivableDrillHref } from './hubRelatoriosLinks';
import { periodToApiOpts, type HubReportPeriod } from './hubRelatoriosPeriod';
import { formatBrl, formatDateBr } from './hubRelatoriosUtils';

type Props = { clinicId: string; unitId: string; period: HubReportPeriod };

const LINE_KIND_LABELS: Record<string, string> = {
  product: 'Produto',
  quote_line: 'Serviço',
  appointment_service: 'Serviço',
  grooming_extra: 'Extra',
  manual: 'Manual',
  fee: 'Taxa',
  service: 'Serviço',
};

const STATUS_LABELS: Record<string, string> = {
  pending: 'Pendente',
  partially_paid: 'Parcial',
  paid: 'Pago',
  cancelled: 'Cancelado',
  refunded: 'Estornado',
};

const PDF_ROW_LIMIT = 800;

function lineKindLabel(kind: string | null | undefined): string {
  if (!kind) return 'Item';
  return LINE_KIND_LABELS[kind] ?? kind;
}

function clientLabel(name: string | null | undefined): string {
  return name?.trim() || 'Venda de balcão';
}

export const HubRelatoriosSalesDetail: React.FC<Props> = ({ clinicId, unitId, period }) => {
  const { showError } = useAlert();
  const navigate = useNavigate();
  const resourceKey = `${clinicId}:${unitId}:${period.mode === 'range' ? `${period.from}-${period.to}` : period.days}:sales-detail`;
  const { loading, refreshing, begin, succeed, finish } = useKeepContentLoad(resourceKey);
  const [data, setData] = useState<HubFinanceSalesDetailReport | null>(null);

  const load = useCallback(async () => {
    begin();
    try {
      setData(await hubFinancialApi.getSalesDetailReport(clinicId, unitId, periodToApiOpts(period)));
      succeed();
    } catch (e) {
      showError((e as Error)?.message || 'Erro ao carregar o descritivo de vendas');
    } finally {
      finish();
    }
  }, [clinicId, unitId, period, showError, begin, succeed, finish]);

  useEffect(() => {
    void load();
  }, [load]);

  const periodLabel = data
    ? `${formatDateBr(data.period.from)} a ${formatDateBr(data.period.to)}`
    : '—';

  const items = data?.items ?? [];
  const exportRows = useMemo(() => items.slice(0, PDF_ROW_LIMIT), [items]);

  const { onCsv: onExport, onPdf } = makeReportExporters({
    clinicId,
    reportId: 'sales-detail' as const,
    unitId,
    title: 'Descritivo de vendas',
    subtitle: periodLabel !== '—' ? periodLabel : null,
    slug: 'descritivo-vendas',
    headers: ['Data', 'Cliente', 'Pet', 'Item', 'Tipo', 'Qtd.', 'Valor', 'Status'],
    rows: exportRows.map((row) => [
      formatDateBr(row.sale_date),
      clientLabel(row.guardian_name),
      row.pet_name ?? '—',
      row.description,
      lineKindLabel(row.line_kind),
      row.quantity,
      row.line_total,
      STATUS_LABELS[row.status] ?? row.status,
    ]),
    showError,
  });

  if (loading && !data) {
    return <HubLoading variant="block" label="Carregando descritivo de vendas…" />;
  }

  return (
    <div className="hub-relatorios__overview">
      <div className="hub-relatorios__overview-toolbar">
        <p className="hub-relatorios__overview-period">
          Data da cobrança no período: <strong>{periodLabel}</strong>
          {data?.notes ? (
            <>
              {' '}
              · <span className="hub-clientes__muted">{data.notes}</span>
            </>
          ) : null}
        </p>
        <HubRelatoriosExportButton
          onClick={onExport}
          onPdf={onPdf}
          disabled={items.length === 0}
        />
      </div>

      <HubRefreshingBanner show={refreshing} label="Atualizando descritivo de vendas…" />

      <div className="hub-servicos__metrics hub-relatorios__kpi-row" aria-live="polite">
        <div className="hub-servicos__metric-card">
          <div className="hub-servicos__metric-card__text">
            <div className="hub-servicos__metric-label">Total vendido</div>
            <div className="hub-servicos__metric-value">{formatBrl(data?.summary.total ?? 0)}</div>
            <div className="hub-servicos__metric-sub">Soma das linhas cobradas</div>
          </div>
          <div className="hub-servicos__metric-icon" aria-hidden>
            <CircleDollarSign size={20} strokeWidth={2} />
          </div>
        </div>
        <div className="hub-servicos__metric-card">
          <div className="hub-servicos__metric-card__text">
            <div className="hub-servicos__metric-label">Vendas</div>
            <div className="hub-servicos__metric-value">
              {(data?.summary.receivables_count ?? 0).toLocaleString('pt-BR')}
            </div>
            <div className="hub-servicos__metric-sub">Cobranças no período</div>
          </div>
          <div className="hub-servicos__metric-icon" aria-hidden>
            <Receipt size={20} strokeWidth={2} />
          </div>
        </div>
        <div className="hub-servicos__metric-card">
          <div className="hub-servicos__metric-card__text">
            <div className="hub-servicos__metric-label">Itens</div>
            <div className="hub-servicos__metric-value">
              {(data?.summary.lines_count ?? 0).toLocaleString('pt-BR')}
            </div>
            <div className="hub-servicos__metric-sub">
              {(data?.summary.quantity ?? 0).toLocaleString('pt-BR', { maximumFractionDigits: 2 })} un.
            </div>
          </div>
          <div className="hub-servicos__metric-icon" aria-hidden>
            <ShoppingBag size={20} strokeWidth={2} />
          </div>
        </div>
        <div className="hub-servicos__metric-card">
          <div className="hub-servicos__metric-card__text">
            <div className="hub-servicos__metric-label">Linhas na lista</div>
            <div className="hub-servicos__metric-value">{items.length.toLocaleString('pt-BR')}</div>
            <div className="hub-servicos__metric-sub">
              {data?.summary.truncated
                ? 'Lista limitada; o total acima considera o período inteiro'
                : 'Clique na linha para abrir a cobrança'}
            </div>
          </div>
          <div className="hub-servicos__metric-icon hub-servicos__metric-icon--muted" aria-hidden>
            <ListOrdered size={20} strokeWidth={2} />
          </div>
        </div>
      </div>

      <section className="hub-relatorios__panel" aria-labelledby="relatorios-sales-detail-title">
        <div className="hub-relatorios__panel-head">
          <div>
            <h2 id="relatorios-sales-detail-title" className="hub-relatorios__section-title">
              O que foi vendido
            </h2>
            <p className="hub-relatorios__panel-sub">
              Cada linha é um item da cobrança. Para ver só um dia, use o período personalizado com a
              mesma data em De e Até.
            </p>
          </div>
          <div className="hub-relatorios__panel-stat">
            <span className="hub-relatorios__panel-stat-label">Total</span>
            <span className="hub-relatorios__panel-stat-value">{formatBrl(data?.summary.total ?? 0)}</span>
          </div>
        </div>

        {items.length === 0 ? (
          <HubRelatoriosEmpty
            title="Nenhuma venda neste período"
            description="Não há itens cobrados nesta unidade para as datas selecionadas."
          />
        ) : (
          <div className="hub-finance-page__table-wrap hub-finance-page__table-wrap--scroll">
            <table className="hub-clientes__table hub-finance-page__panel-table hub-relatorios__table hub-relatorios__table--clickable">
              <thead>
                <tr>
                  <th>Data</th>
                  <th>Cliente</th>
                  <th>Pet</th>
                  <th>Item</th>
                  <th>Tipo</th>
                  <th className="hub-finance-page__th-num">Qtd.</th>
                  <th className="hub-finance-page__th-num">Valor</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {items.map((row) => (
                  <tr
                    key={row.line_id}
                    tabIndex={0}
                    className="hub-relatorios__row-link"
                    onClick={() => navigate(receivableDrillHref(row.receivable_id))}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        navigate(receivableDrillHref(row.receivable_id));
                      }
                    }}
                  >
                    <td>{formatDateBr(row.sale_date)}</td>
                    <td>{clientLabel(row.guardian_name)}</td>
                    <td>{row.pet_name ?? '—'}</td>
                    <td>
                      <div className="hub-relatorios__cell-primary">{row.description}</div>
                    </td>
                    <td>{lineKindLabel(row.line_kind)}</td>
                    <td className="hub-finance-page__td-num">
                      {row.quantity.toLocaleString('pt-BR', { maximumFractionDigits: 2 })}
                    </td>
                    <td className="hub-finance-page__td-num">{formatBrl(row.line_total)}</td>
                    <td>{STATUS_LABELS[row.status] ?? row.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};

export default HubRelatoriosSalesDetail;
