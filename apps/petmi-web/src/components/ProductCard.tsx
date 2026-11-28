import type { ComingSoonProduct, LiveProduct } from '../config/site';
import { Button } from './Button';

export function HubProductCard({ product }: { product: LiveProduct }) {
  return (
    <article className="pm-card pm-card--hub pm-reveal">
      <div className="pm-card--hub-copy">
        <img
          className="pm-card__logo pm-card__logo--lg"
          src={product.logoSrc}
          alt={product.name}
          width={160}
          height={36}
        />
        <h3 className="pm-card__headline">{product.headline}</h3>
        <p className="pm-card__desc">{product.description}</p>
        <ul className="pm-benefit-list" aria-label={`Benefícios do ${product.name}`}>
          {product.benefits.map((benefit) => (
            <li key={benefit}>{benefit}</li>
          ))}
        </ul>
        <Button href={product.marketingUrl} variant="on-hub">
          Conheça o PetMi Hub
        </Button>
      </div>

      <div className="pm-hub-shots">
        <div className="pm-hub-shots__main">
          <img
            src={product.screenshotSrc}
            alt="Interface real do PetMi Hub com a agenda da unidade"
            width={1024}
            height={515}
            loading="lazy"
            decoding="async"
          />
        </div>
        <div className="pm-hub-shots__float" aria-hidden="true">
          <img
            src={product.screenshotSrc}
            alt=""
            width={1024}
            height={515}
            loading="lazy"
            decoding="async"
          />
        </div>
        <div className="pm-hub-shots__glow" aria-hidden="true" />
      </div>
    </article>
  );
}

export function ComingSoonProductCard({
  product,
  tone,
}: {
  product: ComingSoonProduct;
  tone: 'match' | 'shift';
}) {
  return (
    <article className={`pm-card pm-card--soon pm-card--${tone} pm-reveal`}>
      <div className="pm-soon__copy">
        <span className={`pm-badge pm-badge--${tone}`}>Em breve</span>
        <img className="pm-card__logo" src={product.logoSrc} alt={product.name} width={140} height={32} />
        <h3 className="pm-card__headline">{product.headline}</h3>
        <p className="pm-card__desc">{product.description}</p>
      </div>

      <div className={`pm-soon__visual pm-soon__visual--${tone}`} aria-hidden="true">
        {tone === 'match' ? (
          <img
            className="pm-soon__photo"
            src={product.visualSrc}
            alt=""
            width={640}
            height={480}
            loading="lazy"
            decoding="async"
          />
        ) : (
          <div className="pm-soon__graphic">
            <span className="pm-soon__orb pm-soon__orb--1" />
            <span className="pm-soon__orb pm-soon__orb--2" />
            <span className="pm-soon__orb pm-soon__orb--3" />
          </div>
        )}
        <div className="pm-soon__overlay">
          <div className="pm-soon__mark">
            <img src={product.markSrc} alt="" width={40} height={40} />
          </div>
          {tone === 'match' ? (
            <span className="pm-soon__caption">Adoção responsável</span>
          ) : (
            <span className="pm-soon__caption">Talentos e oportunidades</span>
          )}
        </div>
      </div>
    </article>
  );
}
