import { Check } from 'lucide-react';
import {
  AGENDA_PRINT_COLUMN_OPTIONS,
  AGENDA_PRINT_GROUP_LABEL,
  type AgendaPrintColumn,
  type AgendaPrintGroupBy,
  type AgendaPrintLayout,
  type AgendaPrintOptions,
  type AgendaPrintOrientation,
} from './agendaPrintModel';

type Props = {
  options: AgendaPrintOptions;
  onChange: (next: AgendaPrintOptions) => void;
  multiDay: boolean;
};

type SegmentOption<T extends string> = { value: T; label: string };

function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: SegmentOption<T>[];
  onChange: (value: T) => void;
}) {
  return (
    <div className="hub-agenda-print__field">
      <span className="hub-agenda-print__field-label">{label}</span>
      <div className="hub-agenda-print__segment" role="group" aria-label={label}>
        {options.map((opt) => {
          const on = opt.value === value;
          return (
            <button
              key={opt.value}
              type="button"
              className={`hub-agenda-print__segment-btn${on ? ' is-on' : ''}`}
              aria-pressed={on}
              onClick={() => onChange(opt.value)}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function ToggleChip({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <button
      type="button"
      className={`hub-agenda-print__chip${checked ? ' is-on' : ''}`}
      aria-pressed={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span className="hub-agenda-print__chip-mark" aria-hidden>
        {checked ? <Check size={12} strokeWidth={3} /> : null}
      </span>
      {label}
    </button>
  );
}

export function AgendaPrintOptionsBar({ options, onChange, multiDay }: Props) {
  const set = (patch: Partial<AgendaPrintOptions>) => onChange({ ...options, ...patch });

  const toggleColumn = (column: AgendaPrintColumn) => {
    const columns = options.columns.includes(column)
      ? options.columns.filter((c) => c !== column)
      : [...options.columns, column];
    set({ columns });
  };

  const pageLabel =
    options.layout === 'grouped' && !multiDay
      ? 'Uma página por grupo'
      : multiDay
        ? 'Uma página por dia'
        : null;

  const grid = options.layout === 'grid';

  return (
    <div className="hub-agenda-print__options hub-agenda-print-no-print" aria-label="Opções de impressão">
      <Segmented<AgendaPrintLayout>
        label="Formato"
        value={options.layout}
        onChange={(layout) =>
          set({
            layout,
            orientation: layout === 'grid' ? 'landscape' : options.orientation,
          })
        }
        options={[
          { value: 'list', label: 'Lista por horário' },
          { value: 'grouped', label: `Agrupada por ${AGENDA_PRINT_GROUP_LABEL[options.groupBy]}` },
          { value: 'grid', label: 'Grade' },
        ]}
      />

      {options.layout !== 'list' ? (
        <Segmented<AgendaPrintGroupBy>
          label="Agrupar por"
          value={options.groupBy}
          onChange={(groupBy) => set({ groupBy })}
          options={[
            { value: 'professional', label: 'Profissional' },
            { value: 'category', label: 'Grupo de serviço' },
            { value: 'resource', label: 'Recurso' },
          ]}
        />
      ) : null}

      <Segmented<AgendaPrintOrientation>
        label="Orientação"
        value={options.orientation}
        onChange={(orientation) => set({ orientation })}
        options={[
          { value: 'portrait', label: 'Retrato' },
          { value: 'landscape', label: 'Paisagem' },
        ]}
      />

      <fieldset className="hub-agenda-print__columns">
        <legend>Colunas extras</legend>
        <div className="hub-agenda-print__checks">
          {AGENDA_PRINT_COLUMN_OPTIONS.map((col) => (
            <ToggleChip
              key={col.value}
              label={col.label}
              checked={!grid && options.columns.includes(col.value)}
              disabled={grid}
              onChange={() => toggleColumn(col.value)}
            />
          ))}
          {pageLabel && !grid ? (
            <ToggleChip
              label={pageLabel}
              checked={options.pagePerSection}
              onChange={(checked) => set({ pagePerSection: checked })}
            />
          ) : null}
        </div>
      </fieldset>
    </div>
  );
}
