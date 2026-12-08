import React from 'react';

export type PublicPetMiFooterProps = {
  logoSrc?: string;
};

/** Rodapé institucional discreto — não compete com a marca do estabelecimento. */
export const PublicPetMiFooter: React.FC<PublicPetMiFooterProps> = ({
  logoSrc = '/petmi-hub.svg',
}) => {
  return (
    <footer className="hub-public-quote__petmi-footer">
      <p className="hub-public-quote__petmi-credit">Experiência digital por</p>
      <a
        className="hub-public-quote__petmi-brand"
        href="https://hub.petmi.app"
        target="_blank"
        rel="noreferrer"
      >
        <img src={logoSrc} alt="PetMi Hub" width={120} height={28} />
      </a>
      <p className="hub-public-quote__petmi-tagline">Tecnologia para quem cuida.</p>
    </footer>
  );
};

export default PublicPetMiFooter;
