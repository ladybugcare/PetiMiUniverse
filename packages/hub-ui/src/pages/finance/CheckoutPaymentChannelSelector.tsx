import { Link2, Nfc, Wallet } from 'lucide-react';

export type CheckoutPaymentChannel = 'manual' | 'link' | 'tap';

type Props = {
  value: CheckoutPaymentChannel;
  onChange: (value: CheckoutPaymentChannel) => void;
  showLink: boolean;
  showTap: boolean;
  disabled?: boolean;
};

const OPTIONS: Array<{
  id: CheckoutPaymentChannel;
  label: string;
  icon: typeof Wallet;
}> = [
  { id: 'manual', label: 'Manual', icon: Wallet },
  { id: 'link', label: 'Link ao tutor', icon: Link2 },
  { id: 'tap', label: 'Aproximação', icon: Nfc },
];

export function CheckoutPaymentChannelSelector({ value, onChange, showLink, showTap, disabled }: Props) {
  const visible = OPTIONS.filter((option) => {
    if (option.id === 'link') return showLink;
    if (option.id === 'tap') return showTap;
    return true;
  });
  if (visible.length <= 1) return null;

  return (
    <div className="hub-checkout-drawer__channels">
      <p className="hub-checkout-drawer__channels-title" id="checkout-payment-channel-label">
        Como deseja receber?
      </p>
      <div
        className="hub-checkout-drawer__channel-grid"
        role="radiogroup"
        aria-labelledby="checkout-payment-channel-label"
      >
        {visible.map((option) => {
          const Icon = option.icon;
          const selected = value === option.id;
          return (
            <button
              key={option.id}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={disabled}
              className={`hub-checkout-drawer__channel${selected ? ' hub-checkout-drawer__channel--selected' : ''}`}
              onClick={() => onChange(option.id)}
            >
              <Icon size={28} strokeWidth={1.8} aria-hidden className="hub-checkout-drawer__channel-icon" />
              <span>{option.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
