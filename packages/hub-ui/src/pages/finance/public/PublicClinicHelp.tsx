import React from 'react';
import { formatBrPhoneDisplay } from '../../../utils/formatBrPhone';
import { formatPublicClinicAddress } from '../hubPublicClinicContact';

export type PublicClinicHelpProps = {
  clinicName: string;
  phone?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
};

export const PublicClinicHelp: React.FC<PublicClinicHelpProps> = ({
  clinicName,
  phone,
  address,
  city,
  state,
}) => {
  const phoneTrim = phone?.trim() || null;
  const addressLine = formatPublicClinicAddress({ address, city, state });
  const telHref = phoneTrim ? `tel:${phoneTrim.replace(/\D/g, '')}` : null;

  return (
    <section className="hub-public-quote__help" aria-label="Ajuda">
      <h2 className="hub-public-quote__section-title">Precisa de ajuda?</h2>
      <p className="hub-public-quote__help-text">
        Entre em contato com {clinicName} caso tenha dúvidas sobre sua comanda.
      </p>
      {addressLine ? <p className="hub-public-quote__help-meta">{addressLine}</p> : null}
      {telHref && phoneTrim ? (
        <a className="hub-public-quote__help-cta" href={telHref}>
          Fale com a clínica · {formatBrPhoneDisplay(phoneTrim)}
        </a>
      ) : null}
    </section>
  );
};

export default PublicClinicHelp;
