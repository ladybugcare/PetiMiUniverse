import React from 'react';
import { BedDouble, BedSingle, Scissors, Stethoscope } from 'lucide-react';
import type { CockpitOpsCounts, CockpitOpsFilter } from './cockpitOpsBoard';

type Props = {
  counts: CockpitOpsCounts;
  filter: CockpitOpsFilter;
  loading?: boolean;
  onChange: (next: CockpitOpsFilter) => void;
};

const KPIS: Array<{
  id: Exclude<CockpitOpsFilter, 'tudo'>;
  label: string;
  countKey: keyof CockpitOpsCounts;
  icon: typeof BedDouble;
  tone: 'hosp' | 'bed' | 'surg' | 'care';
}> = [
  { id: 'internados', label: 'Internados', countKey: 'internados', icon: BedDouble, tone: 'hosp' },
  { id: 'sem_leito', label: 'Sem leito', countKey: 'semLeito', icon: BedSingle, tone: 'bed' },
  { id: 'cirurgias', label: 'Cirurgias', countKey: 'cirurgias', icon: Scissors, tone: 'surg' },
  { id: 'em_cirurgia', label: 'Em cirurgia', countKey: 'emCirurgia', icon: Stethoscope, tone: 'care' },
];

const VetCockpitOpsKpiStrip: React.FC<Props> = ({ counts, filter, loading = false, onChange }) => {
  return (
    <div className="vet-cockpit-summary__metrics" role="toolbar" aria-label="Indicadores de cirurgias e internações">
      {KPIS.map((kpi) => {
        const active = filter === kpi.id;
        const value = counts[kpi.countKey];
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
              kpi.id === 'sem_leito' && hot ? 'vet-cockpit-kpi--alert' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            aria-pressed={active}
            onClick={() => onChange(active ? 'tudo' : kpi.id)}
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
  );
};

export default VetCockpitOpsKpiStrip;
