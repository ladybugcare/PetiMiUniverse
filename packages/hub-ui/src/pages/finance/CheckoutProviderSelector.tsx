export type CheckoutLinkProvider = 'infinitepay' | 'mercadopago';

type ProviderOption = {
  id: CheckoutLinkProvider;
  name: string;
};

type Props = {
  eligible: ProviderOption[];
  value: CheckoutLinkProvider | null;
  onChange: (value: CheckoutLinkProvider) => void;
  disabled?: boolean;
  unavailableMessage?: string | null;
};

export function CheckoutProviderSelector({
  eligible,
  value,
  onChange,
  disabled,
  unavailableMessage,
}: Props) {
  if (eligible.length === 0) {
    return (
      <p className="hub-clientes__muted" data-testid="checkout-provider-unavailable" role="status">
        {unavailableMessage ||
          'Nenhum provedor de link está disponível. A cobrança manual continua disponível.'}
      </p>
    );
  }
  if (eligible.length === 1) {
    return (
      <p className="hub-clientes__muted" data-testid="checkout-provider-single">
        Link ao tutor via {eligible[0]!.name}
      </p>
    );
  }
  return (
    <fieldset className="hub-checkout-drawer__choice-group" data-testid="checkout-provider-selector">
      <legend className="hub-clientes__label">Provedor do link</legend>
      {eligible.map((provider) => (
        <label key={provider.id} className="hub-checkout-drawer__choice">
          <input
            type="radio"
            name="checkout-link-provider"
            checked={value === provider.id}
            disabled={disabled}
            onChange={() => onChange(provider.id)}
          />
          <span>{provider.name}</span>
        </label>
      ))}
    </fieldset>
  );
}
