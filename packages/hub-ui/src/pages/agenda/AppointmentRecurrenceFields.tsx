import React from 'react';
import { CalendarDays, Receipt } from 'lucide-react';
import { HubDateField } from '../../components/HubDateField';
import { HubSearchableCombobox } from '../../components/HubSearchableCombobox';

export type AppointmentRecurrenceKind = 'daily' | 'weekly' | 'biweekly' | 'monthly';

export type AppointmentRecurrenceForm = {
  kind: AppointmentRecurrenceKind;
  interval_value: number;
  days_of_week: number[];
  end_kind: 'until' | 'occurrences';
  until_date: string;
  occurrences: number;
  billing_mode: 'per_occurrence' | 'periodic_invoice';
  invoice_issue_rule: 'fixed_day' | 'first_business_day';
  invoice_issue_day: number;
  invoice_due_rule: 'same_day' | 'plus_days' | 'fixed_day';
  invoice_due_day: number;
  invoice_due_plus_days: number;
  invoice_discount_percent: number;
};

export const RECURRENCE_LABELS: Record<AppointmentRecurrenceKind, string> = {
  daily: 'Diária',
  weekly: 'Semanal',
  biweekly: 'Quinzenal',
  monthly: 'Mensal',
};

const KIND_OPTIONS: AppointmentRecurrenceKind[] = ['daily', 'weekly', 'biweekly', 'monthly'];
const DOW_LABELS = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'];

const INTERVAL_UNIT: Record<Exclude<AppointmentRecurrenceKind, 'biweekly'>, { one: string; many: string }> = {
  daily: { one: 'dia', many: 'dias' },
  weekly: { one: 'semana', many: 'semanas' },
  monthly: { one: 'mês', many: 'meses' },
};

export function recurrenceIntervalFor(kind: AppointmentRecurrenceKind, intervalValue: number | undefined): number {
  if (kind === 'biweekly') return 2;
  return Math.max(1, Math.floor(intervalValue ?? 1) || 1);
}

export function isoWeekdayFromYmd(ymd: string): number {
  const parsed = new Date(`${ymd}T12:00:00`);
  if (Number.isNaN(parsed.getTime())) return 1;
  return ((parsed.getDay() + 6) % 7) + 1;
}

function intervalUnit(kind: AppointmentRecurrenceKind, value: number): string {
  if (kind === 'biweekly') return 'semanas';
  const unit = INTERVAL_UNIT[kind];
  return value === 1 ? unit.one : unit.many;
}

type AppointmentRecurrenceFieldsProps = {
  idPrefix: string;
  value: AppointmentRecurrenceForm;
  onChange: (next: AppointmentRecurrenceForm) => void;
};

export const AppointmentRecurrenceFields: React.FC<AppointmentRecurrenceFieldsProps> = ({
  idPrefix,
  value,
  onChange,
}) => {
  const set = (patch: Partial<AppointmentRecurrenceForm>) => onChange({ ...value, ...patch });

  const showDays = value.kind === 'weekly' || value.kind === 'biweekly';
  const intervalValue = recurrenceIntervalFor(value.kind, value.interval_value);

  return (
    <div className="nam-recurrence">
      <div className="nam-recurrence__group">
        <span className="nam-label" id={`${idPrefix}-freq-label`}>
          Frequência
        </span>
        <div className="nam-recurrence__chips" role="radiogroup" aria-labelledby={`${idPrefix}-freq-label`}>
          {KIND_OPTIONS.map((kind) => {
            const selected = value.kind === kind;
            return (
              <button
                key={kind}
                type="button"
                role="radio"
                aria-checked={selected}
                className={`nam-recurrence__chip${selected ? ' nam-recurrence__chip--active' : ''}`}
                onClick={() =>
                  set({
                    kind,
                    interval_value: recurrenceIntervalFor(
                      kind,
                      value.kind === 'biweekly' ? 1 : value.interval_value,
                    ),
                  })
                }
              >
                {RECURRENCE_LABELS[kind]}
              </button>
            );
          })}
        </div>
      </div>

      <div className="nam-recurrence__inline">
        {value.kind === 'biweekly' ? (
          <p className="nam-recurrence__sentence">
            A cada <strong>2</strong> semanas
          </p>
        ) : (
          <>
            <label className="nam-recurrence__sentence" htmlFor={`${idPrefix}-interval`}>
              A cada
            </label>
            <input
              id={`${idPrefix}-interval`}
              className="nam-input nam-input--compact"
              type="number"
              min={1}
              max={12}
              value={value.interval_value}
              onChange={(e) => set({ interval_value: Number(e.target.value) })}
              aria-label={`Intervalo em ${intervalUnit(value.kind, intervalValue)}`}
            />
            <span className="nam-recurrence__unit">{intervalUnit(value.kind, intervalValue)}</span>
          </>
        )}
      </div>

      {showDays ? (
        <div className="nam-recurrence__group">
          <span className="nam-label" id={`${idPrefix}-dow-label`}>
            Dias da semana
          </span>
          <div className="nam-dow-chips" role="group" aria-labelledby={`${idPrefix}-dow-label`}>
            {DOW_LABELS.map((label, i) => {
              const dow = i + 1;
              const active = value.days_of_week.includes(dow);
              return (
                <button
                  key={dow}
                  type="button"
                  aria-pressed={active}
                  className={`nam-dow-chip${active ? ' nam-dow-chip--active' : ''}`}
                  onClick={() => {
                    const days = active
                      ? value.days_of_week.filter((d) => d !== dow)
                      : [...value.days_of_week, dow].sort((a, b) => a - b);
                    set({ days_of_week: days });
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      <div className="nam-recurrence__group">
        <span className="nam-label" id={`${idPrefix}-end-label`}>
          Termina
        </span>
        <div className="nam-recurrence__chips" role="radiogroup" aria-labelledby={`${idPrefix}-end-label`}>
          {(
            [
              { value: 'occurrences', label: 'Por quantidade' },
              { value: 'until', label: 'Em uma data' },
            ] as const
          ).map((opt) => {
            const selected = value.end_kind === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={selected}
                className={`nam-recurrence__chip${selected ? ' nam-recurrence__chip--active' : ''}`}
                onClick={() => set({ end_kind: opt.value })}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
        {value.end_kind === 'occurrences' ? (
          <div className="nam-recurrence__inline">
            <label className="nam-recurrence__sentence" htmlFor={`${idPrefix}-occurrences`}>
              Após
            </label>
            <input
              id={`${idPrefix}-occurrences`}
              className="nam-input nam-input--compact"
              type="number"
              min={1}
              max={52}
              value={value.occurrences}
              onChange={(e) => set({ occurrences: Number(e.target.value) })}
            />
            <span className="nam-recurrence__unit">
              {value.occurrences === 1 ? 'ocorrência' : 'ocorrências'}
            </span>
          </div>
        ) : (
          <div className="nam-recurrence__date">
            <HubDateField
              id={`${idPrefix}-until`}
              label="Até"
              valueIso={value.until_date}
              onChangeIso={(until_date) => set({ until_date })}
              showTodayButton={false}
            />
          </div>
        )}
      </div>

      <div className="nam-recurrence__group">
        <span className="nam-label" id={`${idPrefix}-billing-label`}>
          Como quer cobrar esta série?
        </span>
        <div className="nam-recurrence__billing" role="radiogroup" aria-labelledby={`${idPrefix}-billing-label`}>
          <button
            type="button"
            role="radio"
            aria-checked={value.billing_mode === 'per_occurrence'}
            className={`nam-recurrence__billing-card${value.billing_mode === 'per_occurrence' ? ' nam-recurrence__billing-card--selected' : ''}`}
            onClick={() => set({ billing_mode: 'per_occurrence' })}
          >
            <span className="nam-recurrence__billing-icon" aria-hidden>
              <CalendarDays size={16} strokeWidth={2} />
            </span>
            <span className="nam-recurrence__billing-text">
              <span className="nam-recurrence__billing-title">Separado</span>
              <span className="nam-recurrence__billing-desc">Cada dia no caixa, como hoje</span>
            </span>
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={value.billing_mode === 'periodic_invoice'}
            className={`nam-recurrence__billing-card${value.billing_mode === 'periodic_invoice' ? ' nam-recurrence__billing-card--selected' : ''}`}
            onClick={() => set({ billing_mode: 'periodic_invoice' })}
          >
            <span className="nam-recurrence__billing-icon" aria-hidden>
              <Receipt size={16} strokeWidth={2} />
            </span>
            <span className="nam-recurrence__billing-text">
              <span className="nam-recurrence__billing-title">Fatura em série</span>
              <span className="nam-recurrence__billing-desc">Cobrança agrupada no mês</span>
            </span>
          </button>
        </div>
      </div>

      {value.billing_mode === 'periodic_invoice' ? (
        <div className="nam-recurrence__invoice">
          <p className="nam-aside__muted">
            A agenda mantém todas as datas; a cobrança sai numa única fatura por mês.
          </p>
          <div className="nam-recurrence__invoice-row">
            <div className="nam-field nam-recurrence__combo">
              <label className="nam-label">Emitir em</label>
              <HubSearchableCombobox
                id={`${idPrefix}-invoice-issue`}
                options={[
                  { value: 'first_business_day', label: '1º dia útil do mês' },
                  { value: 'fixed_day', label: 'Dia fixo do mês' },
                ]}
                value={value.invoice_issue_rule}
                onChange={(v) => set({ invoice_issue_rule: v as AppointmentRecurrenceForm['invoice_issue_rule'] })}
                clearable={false}
                ariaLabel="Regra de emissão da fatura"
              />
            </div>
            {value.invoice_issue_rule === 'fixed_day' ? (
              <div className="nam-recurrence__inline nam-recurrence__inline--field">
                <label className="nam-label" htmlFor={`${idPrefix}-invoice-issue-day`}>
                  Dia da emissão
                </label>
                <input
                  id={`${idPrefix}-invoice-issue-day`}
                  className="nam-input nam-input--compact"
                  type="number"
                  min={1}
                  max={28}
                  value={value.invoice_issue_day}
                  onChange={(e) => set({ invoice_issue_day: Number(e.target.value) || 1 })}
                />
              </div>
            ) : null}
          </div>
          <div className="nam-recurrence__invoice-row">
            <div className="nam-field nam-recurrence__combo">
              <label className="nam-label">Vencimento</label>
              <HubSearchableCombobox
                id={`${idPrefix}-invoice-due`}
                options={[
                  { value: 'same_day', label: 'Mesmo dia da emissão' },
                  { value: 'plus_days', label: 'Emissão + N dias' },
                  { value: 'fixed_day', label: 'Dia fixo do mês' },
                ]}
                value={value.invoice_due_rule}
                onChange={(v) => set({ invoice_due_rule: v as AppointmentRecurrenceForm['invoice_due_rule'] })}
                clearable={false}
                ariaLabel="Regra de vencimento da fatura"
              />
            </div>
            {value.invoice_due_rule === 'plus_days' ? (
              <div className="nam-recurrence__inline nam-recurrence__inline--field">
                <label className="nam-label" htmlFor={`${idPrefix}-invoice-due-plus`}>
                  Dias após
                </label>
                <input
                  id={`${idPrefix}-invoice-due-plus`}
                  className="nam-input nam-input--compact"
                  type="number"
                  min={0}
                  max={90}
                  value={value.invoice_due_plus_days}
                  onChange={(e) => set({ invoice_due_plus_days: Number(e.target.value) || 0 })}
                />
              </div>
            ) : value.invoice_due_rule === 'fixed_day' ? (
              <div className="nam-recurrence__inline nam-recurrence__inline--field">
                <label className="nam-label" htmlFor={`${idPrefix}-invoice-due-day`}>
                  Dia
                </label>
                <input
                  id={`${idPrefix}-invoice-due-day`}
                  className="nam-input nam-input--compact"
                  type="number"
                  min={1}
                  max={28}
                  value={value.invoice_due_day}
                  onChange={(e) => set({ invoice_due_day: Number(e.target.value) || 1 })}
                />
              </div>
            ) : null}
          </div>
          <div className="nam-recurrence__inline nam-recurrence__inline--field">
            <label className="nam-label" htmlFor={`${idPrefix}-invoice-discount`}>
              Desconto na fatura (%)
            </label>
            <input
              id={`${idPrefix}-invoice-discount`}
              className="nam-input nam-input--compact"
              type="number"
              min={0}
              max={100}
              step={0.01}
              value={value.invoice_discount_percent}
              onChange={(e) =>
                set({
                  invoice_discount_percent: Math.min(100, Math.max(0, Number(e.target.value) || 0)),
                })
              }
            />
          </div>
          <p className="nam-aside__muted">Aplicado sobre o total do mês na emissão.</p>
          <p className="nam-recurrence__preview">
            Fatura mensal · emite{' '}
            {value.invoice_issue_rule === 'first_business_day'
              ? 'no 1º dia útil'
              : `no dia ${value.invoice_issue_day}`}
            {' · vence '}
            {value.invoice_due_rule === 'same_day'
              ? 'no mesmo dia'
              : value.invoice_due_rule === 'plus_days'
                ? `${value.invoice_due_plus_days} dia(s) depois`
                : `no dia ${value.invoice_due_day}`}
            {value.invoice_discount_percent > 0 ? ` · desconto ${value.invoice_discount_percent}%` : ''}
            .
          </p>
        </div>
      ) : null}
    </div>
  );
};

export default AppointmentRecurrenceFields;
