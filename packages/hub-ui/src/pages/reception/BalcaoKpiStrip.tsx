import React from 'react';
import { AlertTriangle, ArrowDownToLine, ArrowUpFromLine, Wallet } from 'lucide-react';
import type { BalcaoFilterChip } from './balcaoBoard';

export type BalcaoKpiCounts = {
  chegadas: number;
  saidas: number;
  cobrar: number;
  atencao: number;
};

const KPIS: {
  id: Exclude<BalcaoFilterChip, 'tudo'>;
  label: string;
  countKey: keyof BalcaoKpiCounts;
  icon: typeof ArrowDownToLine;
  tone: 'arrive' | 'leave' | 'charge' | 'attention';
}[] = [
  { id: 'chegadas', label: 'Chegadas', countKey: 'chegadas', icon: ArrowDownToLine, tone: 'arrive' },
  { id: 'saidas', label: 'Saídas', countKey: 'saidas', icon: ArrowUpFromLine, tone: 'leave' },
  { id: 'cobrar', label: 'Cobranças', countKey: 'cobrar', icon: Wallet, tone: 'charge' },
  { id: 'atencao', label: 'Atenção', countKey: 'atencao', icon: AlertTriangle, tone: 'attention' },
];

export type BalcaoKpiStripProps = {
  filter: BalcaoFilterChip;
  counts: BalcaoKpiCounts;
  showCobrar: boolean;
  loading?: boolean;
  chargesLoading?: boolean;
  onChange: (next: BalcaoFilterChip) => void;
};

const BalcaoKpiStrip: React.FC<BalcaoKpiStripProps> = ({
  filter,
  counts,
  showCobrar,
  loading = false,
  chargesLoading = false,
  onChange,
}) => {
  return (
    <div className="hub-balcao__metrics" role="toolbar" aria-label="Indicadores do balcão">
      {KPIS.map((kpi) => {
        if (kpi.id === 'cobrar' && !showCobrar) return null;
        const active = filter === kpi.id;
        const value = counts[kpi.countKey];
        const pending = loading || (kpi.id === 'cobrar' && chargesLoading);
        const Icon = kpi.icon;
        const hot = !pending && value > 0;
        return (
          <button
            key={kpi.id}
            type="button"
            className={[
              'hub-balcao-kpi',
              `hub-balcao-kpi--${kpi.tone}`,
              active ? 'hub-balcao-kpi--active' : '',
              hot ? 'hub-balcao-kpi--hot' : '',
              kpi.tone === 'attention' && hot ? 'hub-balcao-kpi--alert' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            aria-pressed={active}
            onClick={() => onChange(active ? 'tudo' : kpi.id)}
          >
            <span className="hub-balcao-kpi__icon" aria-hidden>
              <Icon size={16} />
            </span>
            <span className="hub-balcao-kpi__copy">
              <span className="hub-balcao-kpi__value">{pending ? '—' : value}</span>
              <span className="hub-balcao-kpi__label">{kpi.label}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
};

export default BalcaoKpiStrip;
