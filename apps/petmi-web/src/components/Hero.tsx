import { site } from '../config/site';
import { Button } from './Button';
import { HeroComposition } from './HeroComposition';

export function Hero() {
  return (
    <section className="pm-hero" aria-labelledby="pm-hero-title">
      <div className="pm-container pm-hero__grid">
        <div className="pm-reveal">
          <p className="pm-hero__eyebrow">{site.eyebrow}</p>
          <h1 id="pm-hero-title" className="pm-hero__title">
            {site.heroHeadlineBefore}
            <span className="pm-hero__accent">{site.heroHeadlineHighlight}</span>
          </h1>
          <p className="pm-hero__desc">{site.heroDescription}</p>
          <div className="pm-hero__actions">
            <Button href={site.products.hub.marketingUrl} variant="primary">
              Conheça o PetMi Hub
            </Button>
            <Button href={site.anchors.products} variant="secondary">
              Nossos produtos
            </Button>
          </div>
        </div>

        <div className="pm-reveal pm-reveal-delay-2">
          <HeroComposition />
          <span className="pm-sr-only">
            Composição visual do ecossistema PetMi com interface do Hub e fotografia editorial
          </span>
        </div>
      </div>
    </section>
  );
}
