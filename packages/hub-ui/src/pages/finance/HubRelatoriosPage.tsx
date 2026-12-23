import React, { useCallback, useEffect, useMemo } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { AlertCircle, ArrowLeft, Building2 } from 'lucide-react';
import { getStoredClinicId, usePermissions } from '@petimi/web-core';
import { HubRelatoriosCatalog } from './HubRelatoriosCatalog';
import { HubRelatoriosEmailSchedules } from './HubRelatoriosEmailSchedules';
import { HubRelatoriosFinanceOverview } from './HubRelatoriosFinanceOverview';
import { HubRelatoriosPendingPayments } from './HubRelatoriosPendingPayments';
import { HubRelatoriosSalesAdjustments } from './HubRelatoriosSalesAdjustments';
import { HubRelatoriosSalesDetail } from './HubRelatoriosSalesDetail';
import { HubRelatoriosProductSales } from './HubRelatoriosProductSales';
import { HubRelatoriosMovementBySector } from './HubRelatoriosMovementBySector';
import { HubRelatoriosCommissions } from './HubRelatoriosCommissions';
import { HubRelatoriosMyCommissions } from './HubRelatoriosMyCommissions';
import { HubRelatoriosMyAttendances } from './HubRelatoriosMyAttendances';
import { HubRelatoriosMyNoShows } from './HubRelatoriosMyNoShows';
import { HubRelatoriosUnbilled } from './HubRelatoriosUnbilled';
import { HubRelatoriosCashFlow } from './HubRelatoriosCashFlow';
import { HubRelatoriosTopClients } from './HubRelatoriosTopClients';
import { HubRelatoriosClientCohorts } from './HubRelatoriosClientCohorts';
import { HubRelatoriosBirthdays } from './HubRelatoriosBirthdays';
import { HubRelatoriosPackages } from './HubRelatoriosPackages';
import { HubRelatoriosStockPosition } from './HubRelatoriosStockPosition';
import { HubRelatoriosStockMovements } from './HubRelatoriosStockMovements';
import { HubRelatoriosStockAbc } from './HubRelatoriosStockAbc';
import { HubRelatoriosStockTurnover } from './HubRelatoriosStockTurnover';
import { HubRelatoriosAbsentClients } from './HubRelatoriosAbsentClients';
import { HubRelatoriosNoShows } from './HubRelatoriosNoShows';
import { HubRelatoriosBoardingOccupancy } from './HubRelatoriosBoardingOccupancy';
import { HubRelatoriosGroomingProductivity } from './HubRelatoriosGroomingProductivity';
import { HubRelatoriosVaccinesDue } from './HubRelatoriosVaccinesDue';
import { HubRelatoriosExams } from './HubRelatoriosExams';
import { HubRelatoriosPeriodToolbar } from './HubRelatoriosPeriodToolbar';
import {
  HUB_REPORT_CATEGORIES,
  HUB_REPORTS,
  SCHEDULABLE_REPORT_IDS,
  canAccessReportsArea,
  parseHubReportId,
  reportAllowed,
  type HubReportId,
} from './hubRelatoriosConfig';
import {
  parseReportPeriodFromSearch,
  type HubReportPeriod,
} from './hubRelatoriosPeriod';
import { todayYmd } from '../../utils/hubCalendar';
import { useSelectedUnitId } from '../../utils/useSelectedUnitId';
import '../clientes/clientes.css';
import '../servicos/servicos-page.css';
import './hub-finance-page.css';

function writePeriodToParams(next: URLSearchParams, period: HubReportPeriod) {
  if (period.mode === 'range') {
    next.set('from', period.from);
    next.set('to', period.to);
    next.delete('days');
  } else {
    next.set('days', String(period.days));
    next.delete('from');
    next.delete('to');
  }
}

const HubRelatoriosPage: React.FC = () => {
  const { hasPermission, loading: permLoading } = usePermissions();
  const [searchParams, setSearchParams] = useSearchParams();
  const clinicId = getStoredClinicId();
  const unitId = useSelectedUnitId();
  const reportId = parseHubReportId(searchParams.get('relatorio'));

  const canAccess = canAccessReportsArea(hasPermission);
  const canScheduleReports = SCHEDULABLE_REPORT_IDS.some((id) => {
    const def = HUB_REPORTS.find((r) => r.id === id);
    return def ? reportAllowed(hasPermission, def) : false;
  });

  const activeReport = useMemo(() => {
    if (!reportId) return null;
    const def = HUB_REPORTS.find((r) => r.id === reportId);
    if (!def || !reportAllowed(hasPermission, def)) return null;
    return def;
  }, [reportId, hasPermission]);

  const period = useMemo(() => {
    const absent = activeReport?.periodFilter === 'absent';
    const lookahead = activeReport?.periodFilter === 'lookahead';
    return parseReportPeriodFromSearch(searchParams, { absent, lookahead });
  }, [searchParams, activeReport]);

  const periodInvalid =
    period.mode === 'range' && period.from > period.to;

  const setReport = useCallback(
    (id: HubReportId | null) => {
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        if (id) {
          next.set('relatorio', id);
          const def = HUB_REPORTS.find((r) => r.id === id);
          if (def?.periodFilter === 'absent') {
            next.delete('from');
            next.delete('to');
            const d = Number(next.get('days') || '60');
            next.set('days', String([30, 60, 90, 180].includes(d) ? d : 60));
          } else if (def?.periodFilter === 'lookahead') {
            next.delete('from');
            next.delete('to');
            const d = Number(next.get('days') || '30');
            next.set('days', String([7, 14, 30, 60].includes(d) ? d : 30));
          } else if (def?.periodFilter === 'standard') {
            if (!next.get('from') && !next.get('to') && !next.get('days')) {
              if (id === 'sales-detail') {
                const today = todayYmd();
                next.set('from', today);
                next.set('to', today);
              } else {
                next.set('days', '30');
              }
            }
          }
        } else {
          next.delete('relatorio');
        }
        return next;
      });
    },
    [setSearchParams],
  );

  const setPeriod = useCallback(
    (nextPeriod: HubReportPeriod) => {
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        writePeriodToParams(next, nextPeriod);
        return next;
      });
    },
    [setSearchParams],
  );

  useEffect(() => {
    if (permLoading) return;
    if (reportId && !activeReport) {
      setReport(null);
    }
  }, [permLoading, reportId, activeReport, setReport]);

  if (!permLoading && !canAccess) {
    return <Navigate to="/hub/clientes" replace />;
  }

  if (!clinicId) {
    return (
      <div className="hub-clientes hub-servicos-page hub-finance-page">
        <div className="hub-clientes__main">
          <p className="hub-clientes__muted">Selecione uma clínica no cabeçalho.</p>
        </div>
      </div>
    );
  }

  const needsUnit = activeReport?.requiresUnit;
  const periodFilter = activeReport?.periodFilter;

  return (
    <div className="hub-clientes hub-servicos-page hub-finance-page hub-relatorios-page">
      <div className="hub-clientes__main">
        {activeReport ? (
          <div className="hub-clientes__title-block hub-relatorios__title-block">
            <button type="button" className="hub-relatorios__back" onClick={() => setReport(null)}>
              <ArrowLeft size={18} aria-hidden />
              Voltar ao catálogo
            </button>
            <div className="hub-relatorios__title-head">
              <div className="hub-relatorios__title-main">
                <div className="hub-relatorios__title-row">
                  <h1 className="hub-clientes__title">{activeReport.title}</h1>
                  <span
                    className={`hub-relatorios__meta-pill hub-relatorios__meta-pill--${activeReport.category}`}
                  >
                    {HUB_REPORT_CATEGORIES[activeReport.category]}
                  </span>
                </div>
                <p className="hub-clientes__subtitle">{activeReport.description}</p>
              </div>
              {periodFilter ? (
                <HubRelatoriosPeriodToolbar
                  variant={periodFilter}
                  period={period}
                  onChange={setPeriod}
                  inline
                />
              ) : null}
            </div>
          </div>
        ) : null}

        {!activeReport ? (
          <>
            <HubRelatoriosCatalog hasPermission={hasPermission} onSelectReport={setReport} />
            {canScheduleReports ? (
              <HubRelatoriosEmailSchedules clinicId={clinicId} unitId={unitId} />
            ) : null}
          </>
        ) : (
          <>
            {needsUnit && !unitId ? (
              <div className="hub-finance-page__callout hub-finance-page__callout--hint" role="status">
                <Building2 size={18} className="hub-finance-page__callout-icon" aria-hidden />
                <div>
                  <strong>Selecione uma unidade</strong>
                  <p className="hub-relatorios__callout-text">
                    Este relatório depende da unidade ativa no cabeçalho para carregar os dados.
                  </p>
                </div>
              </div>
            ) : null}

            {periodInvalid ? (
              <div className="hub-finance-page__callout hub-finance-page__callout--hint" role="alert">
                <AlertCircle size={18} className="hub-finance-page__callout-icon" aria-hidden />
                <div>
                  <strong>Intervalo inválido</strong>
                  <p className="hub-relatorios__callout-text">
                    Ajuste as datas do período para carregar o relatório.
                  </p>
                </div>
              </div>
            ) : null}

            {!periodInvalid && activeReport.id === 'finance-overview' && unitId ? (
              <HubRelatoriosFinanceOverview clinicId={clinicId} unitId={unitId} period={period} />
            ) : null}

            {!periodInvalid && activeReport.id === 'pending-payments' && unitId ? (
              <HubRelatoriosPendingPayments clinicId={clinicId} unitId={unitId} />
            ) : null}

            {!periodInvalid && activeReport.id === 'sales-adjustments' && unitId ? (
              <HubRelatoriosSalesAdjustments clinicId={clinicId} unitId={unitId} period={period} />
            ) : null}

            {!periodInvalid && activeReport.id === 'sales-detail' && unitId ? (
              <HubRelatoriosSalesDetail clinicId={clinicId} unitId={unitId} period={period} />
            ) : null}

            {!periodInvalid && activeReport.id === 'product-sales' && unitId ? (
              <HubRelatoriosProductSales clinicId={clinicId} unitId={unitId} period={period} />
            ) : null}

            {!periodInvalid && activeReport.id === 'movement-by-sector' && unitId ? (
              <HubRelatoriosMovementBySector clinicId={clinicId} unitId={unitId} period={period} />
            ) : null}

            {!periodInvalid && activeReport.id === 'my-commissions' && unitId ? (
              <HubRelatoriosMyCommissions clinicId={clinicId} unitId={unitId} period={period} />
            ) : null}

            {!periodInvalid && activeReport.id === 'commissions' && unitId ? (
              <HubRelatoriosCommissions clinicId={clinicId} unitId={unitId} period={period} />
            ) : null}

            {!periodInvalid && activeReport.id === 'my-attendances' ? (
              <HubRelatoriosMyAttendances clinicId={clinicId} unitId={unitId} period={period} />
            ) : null}

            {!periodInvalid && activeReport.id === 'my-no-shows' ? (
              <HubRelatoriosMyNoShows clinicId={clinicId} unitId={unitId} period={period} />
            ) : null}

            {!periodInvalid && activeReport.id === 'unbilled' && unitId ? (
              <HubRelatoriosUnbilled clinicId={clinicId} unitId={unitId} period={period} />
            ) : null}

            {!periodInvalid && activeReport.id === 'cash-flow' && unitId ? (
              <HubRelatoriosCashFlow clinicId={clinicId} unitId={unitId} period={period} />
            ) : null}

            {!periodInvalid && activeReport.id === 'top-clients' && unitId ? (
              <HubRelatoriosTopClients clinicId={clinicId} unitId={unitId} period={period} />
            ) : null}

            {!periodInvalid && activeReport.id === 'client-cohorts' ? (
              <HubRelatoriosClientCohorts clinicId={clinicId} unitId={unitId} period={period} />
            ) : null}

            {!periodInvalid && activeReport.id === 'birthdays' && period.mode === 'preset' ? (
              <HubRelatoriosBirthdays clinicId={clinicId} days={period.days} />
            ) : null}

            {!periodInvalid && activeReport.id === 'packages' ? (
              <HubRelatoriosPackages clinicId={clinicId} period={period} />
            ) : null}

            {activeReport.id === 'stock-position' ? <HubRelatoriosStockPosition clinicId={clinicId} /> : null}

            {!periodInvalid && activeReport.id === 'stock-movements' ? (
              <HubRelatoriosStockMovements clinicId={clinicId} period={period} />
            ) : null}

            {!periodInvalid && activeReport.id === 'stock-abc' ? (
              <HubRelatoriosStockAbc clinicId={clinicId} period={period} />
            ) : null}

            {!periodInvalid && activeReport.id === 'stock-turnover' ? (
              <HubRelatoriosStockTurnover clinicId={clinicId} period={period} />
            ) : null}

            {!periodInvalid && activeReport.id === 'absent-clients' && period.mode === 'preset' ? (
              <HubRelatoriosAbsentClients clinicId={clinicId} unitId={unitId} days={period.days} />
            ) : null}

            {!periodInvalid && activeReport.id === 'no-shows' ? (
              <HubRelatoriosNoShows clinicId={clinicId} unitId={unitId} period={period} />
            ) : null}

            {!periodInvalid && activeReport.id === 'boarding-occupancy' ? (
              <HubRelatoriosBoardingOccupancy clinicId={clinicId} unitId={unitId} period={period} />
            ) : null}

            {!periodInvalid && activeReport.id === 'grooming-productivity' ? (
              <HubRelatoriosGroomingProductivity clinicId={clinicId} unitId={unitId} period={period} />
            ) : null}

            {!periodInvalid && activeReport.id === 'vaccines-due' && period.mode === 'preset' ? (
              <HubRelatoriosVaccinesDue clinicId={clinicId} days={period.days} />
            ) : null}

            {!periodInvalid && activeReport.id === 'exams-requested' ? (
              <HubRelatoriosExams clinicId={clinicId} period={period} />
            ) : null}
          </>
        )}
      </div>
    </div>
  );
};

export default HubRelatoriosPage;
