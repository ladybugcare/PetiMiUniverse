import React from 'react';

export type ReceivableCancelIntent = 'void_sale' | 'reissue_billing';

type Props = {
  idPrefix: string;
  value: ReceivableCancelIntent;
  onChange: (next: ReceivableCancelIntent) => void;
  disabled?: boolean;
};

const OPTIONS: Array<{
  value: ReceivableCancelIntent;
  slug: string;
  title: string;
  description: string;
}> = [
  {
    value: 'void_sale',
    slug: 'void',
    title: 'Anular a venda',
    description: 'Cancela a cobrança e a comanda. Os itens não voltam a ser faturáveis.',
  },
  {
    value: 'reissue_billing',
    slug: 'reissue',
    title: 'Corrigir cobrança',
    description: 'Remove só este recebível e reabre os itens para faturar de novo.',
  },
];

/** Escolha entre anular a venda ou só corrigir a cobrança (reabrir itens). Visual dos cards de escolha do checkout Hub. */
export function HubReceivableCancelIntentField({ idPrefix, value, onChange, disabled }: Props) {
  return (
    <fieldset className="hub-checkout-drawer__choice-group" disabled={disabled}>
      <legend className="hub-clientes__label">O que deseja fazer?</legend>
      {OPTIONS.map((option) => {
        const selected = value === option.value;
        return (
          <label
            key={option.value}
            htmlFor={`${idPrefix}-${option.slug}`}
            className={`hub-checkout-drawer__choice hub-checkout-drawer__choice--stacked${
              selected ? ' hub-checkout-drawer__choice--selected' : ''
            }${disabled ? ' hub-checkout-drawer__choice--disabled' : ''}`}
          >
            <input
              id={`${idPrefix}-${option.slug}`}
              type="radio"
              name={`${idPrefix}-intent`}
              checked={selected}
              disabled={disabled}
              onChange={() => onChange(option.value)}
            />
            <span className="hub-checkout-drawer__choice-radio" aria-hidden />
            <span className="hub-checkout-drawer__choice-label">
              <strong>{option.title}</strong>
              <span className="hub-checkout-drawer__choice-desc">{option.description}</span>
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}
