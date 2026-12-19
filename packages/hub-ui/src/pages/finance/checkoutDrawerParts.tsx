import React, { forwardRef } from 'react';
import { Phone, User } from 'lucide-react';
import { HubSearchableCombobox } from '../../components/HubSearchableCombobox';
import { formatBrPhoneDisplay } from '../../utils/formatBrPhone';

export type CheckoutDrawerHeroProps = {
  guardianName: string;
  guardianPhone?: string | null;
  petNames?: string[];
  badges?: React.ReactNode;
};

export function CheckoutDrawerHero({
  guardianName,
  guardianPhone,
  petNames = [],
  badges,
}: CheckoutDrawerHeroProps) {
  return (
    <section className="hub-checkout-drawer__hero">
      <div className="hub-checkout-drawer__hero-main">
        <div className="hub-checkout-drawer__hero-row">
          <User size={16} aria-hidden />
          <strong>{guardianName || 'Tutor não informado'}</strong>
        </div>
        {guardianPhone ? (
          <div className="hub-checkout-drawer__hero-row hub-clientes__muted">
            <Phone size={14} aria-hidden />
            <span>{formatBrPhoneDisplay(guardianPhone)}</span>
          </div>
        ) : null}
        {petNames.length > 0 ? (
          <div className="hub-checkout-drawer__pet-chips">
            {petNames.map((name) => (
              <span key={name} className="hub-checkout-drawer__pet-chip">
                {name}
              </span>
            ))}
          </div>
        ) : null}
      </div>
      {badges ? <div className="hub-checkout-drawer__hero-meta">{badges}</div> : null}
    </section>
  );
}

export type CheckoutDrawerSummaryCellProps = {
  label: string;
  value: React.ReactNode;
  highlight?: boolean;
};

export function CheckoutDrawerSummaryCell({ label, value, highlight = false }: CheckoutDrawerSummaryCellProps) {
  return (
    <div
      className={`hub-checkout-drawer__summary-cell${highlight ? ' hub-checkout-drawer__summary-cell--highlight' : ''}`}
    >
      <span className="hub-checkout-drawer__summary-label">{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

export type CheckoutDrawerSummaryGridProps = {
  children: React.ReactNode;
  columns?: 3 | 4;
};

export function CheckoutDrawerSummaryGrid({ children, columns = 3 }: CheckoutDrawerSummaryGridProps) {
  return (
    <section
      className={`hub-checkout-drawer__summary-grid${columns === 4 ? ' hub-checkout-drawer__summary-grid--quad' : ''}`}
    >
      {children}
    </section>
  );
}

export type CheckoutDrawerSectionProps = {
  title: string;
  hint?: string;
  /** Ação opcional alinhada ao título (ex.: botão Incluir produto). */
  action?: React.ReactNode;
  children: React.ReactNode;
};

export function CheckoutDrawerSection({ title, hint, action, children }: CheckoutDrawerSectionProps) {
  return (
    <section className="hub-checkout-drawer__section">
      <div className="hub-checkout-drawer__section-head">
        <h3 className="hub-checkout-drawer__section-title">{title}</h3>
        {action ? <div className="hub-checkout-drawer__section-action">{action}</div> : null}
      </div>
      {hint ? <p className="hub-clientes__muted hub-checkout-drawer__hint">{hint}</p> : null}
      {children}
    </section>
  );
}

export type CheckoutDrawerBillingAction = 'receive_now' | 'leave_pending' | 'cancel' | 'send_charge';

export type CheckoutDrawerActionTabsProps = {
  action: CheckoutDrawerBillingAction;
  onActionChange: (action: CheckoutDrawerBillingAction) => void;
  tabs: Array<{ value: CheckoutDrawerBillingAction; label: string }>;
};

export function CheckoutDrawerActionTabs({ action, onActionChange, tabs }: CheckoutDrawerActionTabsProps) {
  return (
    <div className="hub-checkout-drawer__action-tabs" role="tablist" aria-label="Ação de cobrança">
      {tabs.map(({ value, label }) => (
        <button
          key={value}
          type="button"
          role="tab"
          aria-selected={action === value}
          className={`hub-checkout-drawer__action-tab${action === value ? ' hub-checkout-drawer__action-tab--active' : ''}`}
          onClick={() => onActionChange(value)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

export type CheckoutDrawerBillingShellProps = {
  children: React.ReactNode;
  className?: string;
};

/** Agrupa abas de ação + painel (pagamento, cancelamento, etc.) com o mesmo espaçamento do Caixa. */
export const CheckoutDrawerBillingShell = forwardRef<HTMLDivElement, CheckoutDrawerBillingShellProps>(
  function CheckoutDrawerBillingShell({ children, className }, ref) {
    return (
      <div ref={ref} className={`hub-checkout-drawer__billing${className ? ` ${className}` : ''}`}>
        {children}
      </div>
    );
  },
);

export type CheckoutDrawerCancelReasonFieldProps = {
  id: string;
  value: string;
  onChange: (value: string) => void;
};

export function CheckoutDrawerCancelReasonField({ id, value, onChange }: CheckoutDrawerCancelReasonFieldProps) {
  return (
    <div className="hub-checkout-drawer__field">
      <label className="hub-checkout-drawer__field-label" htmlFor={id}>
        Motivo do cancelamento (obrigatório)
      </label>
      <textarea
        id={id}
        className="hub-checkout-drawer__field-control hub-checkout-drawer__field-control--textarea"
        rows={3}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="Informe o motivo (mín. 3 caracteres)"
      />
    </div>
  );
}

export type CheckoutDrawerGrouping = 'all' | 'by_pet';

export type CheckoutDrawerPetGroupOption = {
  index: number;
  label: string;
};

export type CheckoutDrawerChargeGroup = {
  groupIndex: number;
  label: string;
  total: number;
};

type CheckoutDrawerSegmentedOption<T extends string> = {
  value: T;
  label: string;
};

function CheckoutDrawerSegmented<T extends string>({
  name,
  value,
  onChange,
  options,
  ariaLabel,
}: {
  name: string;
  value: T;
  onChange: (value: T) => void;
  options: Array<CheckoutDrawerSegmentedOption<T>>;
  ariaLabel: string;
}) {
  return (
    <div className="hub-checkout-drawer__segmented" role="radiogroup" aria-label={ariaLabel}>
      {options.map((option) => (
        <label
          key={option.value}
          className={`hub-checkout-drawer__segmented-option${value === option.value ? ' hub-checkout-drawer__segmented-option--active' : ''}`}
        >
          <input
            type="radio"
            name={name}
            checked={value === option.value}
            onChange={() => onChange(option.value)}
          />
          <span>{option.label}</span>
        </label>
      ))}
    </div>
  );
}

export type CheckoutDrawerAdvancedOptionsProps = {
  grouping: CheckoutDrawerGrouping;
  onGroupingChange: (grouping: CheckoutDrawerGrouping) => void;
  tutorGroupIdx: number;
  onTutorGroupIdxChange: (index: number) => void;
  petGroupOptions: CheckoutDrawerPetGroupOption[];
  hasTutorOnlyItems: boolean;
  groupTotals: CheckoutDrawerChargeGroup[];
  formatMoney: (value: number) => string;
};

export function CheckoutDrawerAdvancedOptions({
  grouping,
  onGroupingChange,
  tutorGroupIdx,
  onTutorGroupIdxChange,
  petGroupOptions,
  hasTutorOnlyItems,
  groupTotals,
  formatMoney,
}: CheckoutDrawerAdvancedOptionsProps) {
  const showTutorAttach = grouping === 'by_pet' && hasTutorOnlyItems && petGroupOptions.length >= 2;
  const showChargeSummary = grouping === 'by_pet' && groupTotals.length > 1;

  return (
    <details className="hub-checkout-drawer__advanced">
      <summary className="hub-checkout-drawer__advanced-summary">
        <span>Opções avançadas</span>
        <span className="hub-checkout-drawer__advanced-summary-state">
          {grouping === 'by_pet' ? 'Por pet' : 'Uma cobrança'}
        </span>
      </summary>
      <div className="hub-checkout-drawer__advanced-body">
        <fieldset className="hub-checkout-drawer__choice-group">
          <legend className="hub-checkout-drawer__field-label">Agrupamento</legend>
          <CheckoutDrawerSegmented
            name="checkout-grp"
            ariaLabel="Agrupamento da cobrança"
            value={grouping}
            onChange={onGroupingChange}
            options={[
              { value: 'all', label: 'Uma cobrança' },
              { value: 'by_pet', label: 'Por pet' },
            ]}
          />
          <p className="hub-checkout-drawer__advanced-hint">
            {grouping === 'by_pet'
              ? 'Gera uma cobrança separada para cada pet da comanda.'
              : 'Junta todos os itens em uma única cobrança para o tutor.'}
          </p>
        </fieldset>

        {showTutorAttach ? (
          <div className="hub-checkout-drawer__field">
            <label className="hub-checkout-drawer__field-label" htmlFor="tutor-group-idx">
              Itens sem pet
            </label>
            <select
              id="tutor-group-idx"
              className="hub-checkout-drawer__field-control"
              value={Math.min(Math.max(0, tutorGroupIdx), petGroupOptions.length - 1)}
              onChange={(e) => onTutorGroupIdxChange(Number(e.target.value) || 0)}
            >
              {petGroupOptions.map((option) => (
                <option key={option.index} value={option.index}>
                  Entram na cobrança de {option.label}
                </option>
              ))}
            </select>
            <p className="hub-checkout-drawer__advanced-hint">
              Produtos e serviços do tutor, sem pet, seguem para a cobrança escolhida.
            </p>
          </div>
        ) : null}

        {showChargeSummary ? (
          <div className="hub-checkout-drawer__charge-summary">
            <p className="hub-checkout-drawer__field-label">Cobranças geradas</p>
            <ul className="hub-checkout-drawer__charge-summary-list">
              {groupTotals.map((group) => (
                <li key={group.groupIndex} className="hub-checkout-drawer__charge-summary-row">
                  <span>{group.label}</span>
                  <strong>{formatMoney(group.total)}</strong>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </details>
  );
}

export type CheckoutDrawerPrepaidFieldProps = {
  checked: boolean;
  onChange: (checked: boolean) => void;
  serviceInProgress?: boolean;
};

export function CheckoutDrawerPrepaidField({
  checked,
  onChange,
  serviceInProgress = false,
}: CheckoutDrawerPrepaidFieldProps) {
  return (
    <div className="hub-checkout-drawer__prepaid">
      <label className="hub-checkout-drawer__prepaid-label">
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span>Pagamento antecipado</span>
      </label>
      <p className="hub-checkout-drawer__advanced-hint">
        {checked
          ? serviceInProgress
            ? 'A forma e o valor acima entram agora. Este recebimento fica marcado como adiantamento enquanto o serviço continua.'
            : 'A forma e o valor acima entram agora. Este recebimento fica marcado como adiantamento.'
          : 'A forma e o valor acima entram agora. Marque só se este recebimento for um adiantamento.'}
      </p>
    </div>
  );
}

export type CheckoutDrawerPaymentFieldsProps = {
  amountId: string;
  amountLabel: string;
  amount: string;
  onAmountChange: (value: string) => void;
  amountPlaceholder?: string;
  onFillTotal?: () => void;
  fillTotalLabel?: string;
  balanceHint?: string;
  methodId: string;
  methodLabel?: string;
  paymentMethod: string;
  onPaymentMethodChange: (value: string) => void;
  paymentMethodOptions: { value: string; label: string }[];
  methodHint?: React.ReactNode;
  notesId?: string;
  notesLabel?: string;
  notes?: string;
  onNotesChange?: (value: string) => void;
  notesPlaceholder?: string;
};

export function CheckoutDrawerPaymentFields({
  amountId,
  amountLabel,
  amount,
  onAmountChange,
  amountPlaceholder,
  onFillTotal,
  fillTotalLabel = 'Receber total',
  balanceHint,
  methodId,
  methodLabel = 'Forma de pagamento',
  paymentMethod,
  onPaymentMethodChange,
  paymentMethodOptions,
  methodHint,
  notesId,
  notesLabel = 'Observações',
  notes,
  onNotesChange,
  notesPlaceholder = 'Opcional',
}: CheckoutDrawerPaymentFieldsProps) {
  return (
    <section className="hub-checkout-drawer__payment-block">
      <div className="hub-clientes__field">
        <label className="hub-clientes__label" htmlFor={amountId}>
          {amountLabel}
        </label>
        <div className="hub-checkout-drawer__amount-row">
          <input
            id={amountId}
            type="text"
            inputMode="decimal"
            className="hub-clientes__input"
            value={amount}
            onChange={(e) => onAmountChange(e.target.value)}
            placeholder={amountPlaceholder}
          />
          {onFillTotal ? (
            <button type="button" className="hub-clientes__btn hub-clientes__btn--ghost hub-clientes__btn--sm" onClick={onFillTotal}>
              {fillTotalLabel}
            </button>
          ) : null}
        </div>
        {balanceHint ? <p className="hub-clientes__muted">{balanceHint}</p> : null}
      </div>

      <div className="hub-clientes__field">
        <label className="hub-clientes__label" htmlFor={methodId}>
          {methodLabel}
        </label>
        <HubSearchableCombobox
          id={methodId}
          className="hub-combobox--clientes"
          options={paymentMethodOptions}
          value={paymentMethod}
          onChange={onPaymentMethodChange}
          placeholder="Selecionar forma"
          clearable={false}
          ariaLabel={methodLabel}
        />
        {methodHint}
      </div>

      {notesId && onNotesChange ? (
        <div className="hub-clientes__field">
          <label className="hub-clientes__label" htmlFor={notesId}>
            {notesLabel}
          </label>
          <input
            id={notesId}
            className="hub-clientes__input"
            value={notes ?? ''}
            onChange={(e) => onNotesChange(e.target.value)}
            placeholder={notesPlaceholder}
          />
        </div>
      ) : null}
    </section>
  );
}
