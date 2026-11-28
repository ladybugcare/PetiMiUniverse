import { site } from '../config/site';

export function Footer() {
  const year = new Date().getFullYear();

  return (
    <footer className="pm-footer">
      <div className="pm-container">
        <div className="pm-footer__grid">
          <div className="pm-footer__brand">
            <a href={site.anchors.top} aria-label="PetMi — início" className="pm-footer__logo">
              <img src="/brand/petmi-logo.svg" alt="PetMi" width={150} height={36} />
            </a>
            <p className="pm-footer__blurb">{site.footerBlurb}</p>
          </div>

          <div className="pm-footer__cols">
            <div className="pm-footer__col">
              <h3>Produtos</h3>
              <ul>
                <li>
                  <a href={site.products.hub.marketingUrl}>PetMi Hub</a>
                </li>
                <li>
                  <span className="pm-footer__muted">PetMi Match — Em breve</span>
                </li>
                <li>
                  <span className="pm-footer__muted">PetMi Shift — Em breve</span>
                </li>
              </ul>
            </div>

            <div className="pm-footer__col">
              <h3>Empresa</h3>
              <ul>
                <li>
                  <a href={site.anchors.about}>Sobre nós</a>
                </li>
                <li>
                  <a href={site.ladybug} target="_blank" rel="noopener noreferrer">
                    Ladybug Labs
                  </a>
                </li>
              </ul>
            </div>

            <div className="pm-footer__col">
              <h3>Contato</h3>
              <ul>
                <li>
                  <a href={site.instagram} target="_blank" rel="noopener noreferrer">
                    Instagram
                  </a>
                </li>
              </ul>
            </div>
          </div>
        </div>

        <div className="pm-footer__bottom">
          <span>© {year} PetMi</span>
          <a href={site.ladybug} target="_blank" rel="noopener noreferrer">
            Uma criação Ladybug Labs
          </a>
        </div>
      </div>
    </footer>
  );
}
