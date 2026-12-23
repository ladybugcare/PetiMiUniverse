import infinitePayLogo from './assets/infinitepay-logo.svg';
import mercadoPagoLogo from './assets/mercadopago-logo.svg';

type ProviderLogoProps = {
  provider: 'infinitepay' | 'mercadopago';
};

export function HubRecebeProviderLogo({ provider }: ProviderLogoProps) {
  if (provider === 'infinitepay') {
    return (
      <img
        className="hub-recebe__logo hub-recebe__logo--infinitepay"
        src={infinitePayLogo}
        alt=""
        width={108}
        height={24}
      />
    );
  }
  return (
    <img
      className="hub-recebe__logo hub-recebe__logo--mercadopago"
      src={mercadoPagoLogo}
      alt=""
      width={36}
      height={25}
    />
  );
}
