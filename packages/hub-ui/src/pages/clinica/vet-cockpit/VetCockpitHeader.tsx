import React from 'react';
import { AlarmClock, CheckCircle2, Clock3, Stethoscope } from 'lucide-react';
import type { CockpitQueueFilter, TurnSummary } from './vetCockpitUtils';

type Props = {
  summary: TurnSummary;
  dateLabel: string;
  filter: CockpitQueueFilter;
  loading?: boolean;
  onFilterChange: (next: CockpitQueueFilter) => void;
};

const KPIS: Array<{
  id: Exclude<CockpitQueueFilter, 'tudo'>;
  label: string;
  countKey: 'remaining' | 'inCare' | 'late' | 'done';
  icon: typeof Clock3;
  tone: 'wait' | 'care' | 'late' | 'done';
}> = [
  { id: 'restantes', label: 'Restantes', countKey: 'remaining', icon: Clock3, tone: 'wait' },
  { id: 'atendimento', label: 'Em atendimento', countKey: 'inCare', icon: Stethoscope, tone: 'care' },
  { id: 'atrasados', label: 'Atrasados', countKey: 'late', icon: AlarmClock, tone: 'late' },
  { id: 'finalizados', label: 'Finalizados', countKey: 'done', icon: CheckCircle2, tone: 'done' },
];

const VetCockpitHeader: React.FC<Props> = ({ summary, dateLabel, filter, loading = false, onFilterChange }) => {
  return (
    <section className="vet-cockpit-summary" aria-label="Resumo do dia">
      <p className="vet-cockpit-summary__date">{dateLabel}</p>
      <div className="vet-cockpit-summary__metrics" role="toolbar" aria-label="Indicadores da fila">
        {KPIS.map((kpi) => {
          const active = filter === kpi.id;
          const value = summary[kpi.countKey];
          const hot = !loading && value > 0;
          const Icon = kpi.icon;
          return (
            <button
              key={kpi.id}
              type="button"
              className={[
                'vet-cockpit-kpi',
                `vet-cockpit-kpi--${kpi.tone}`,
                active ? 'vet-cockpit-kpi--active' : '',
                hot ? 'vet-cockpit-kpi--hot' : '',
                kpi.tone === 'late' && hot ? 'vet-cockpit-kpi--alert' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              aria-pressed={active}
              onClick={() => onFilterChange(active ? 'tudo' : kpi.id)}
            >
              <span className="vet-cockpit-kpi__icon" aria-hidden>
                <Icon size={16} />
              </span>
              <span className="vet-cockpit-kpi__copy">
                <span className="vet-cockpit-kpi__value">{loading ? '—' : value}</span>
                <span className="vet-cockpit-kpi__label">{kpi.label}</span>
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
};

export default VetCockpitHeader;
