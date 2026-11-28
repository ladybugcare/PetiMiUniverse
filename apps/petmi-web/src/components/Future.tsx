import { site } from '../config/site';
import { Button } from './Button';
import { EcosystemOrbit } from './EcosystemOrbit';
import { Section } from './Section';

export function Future() {
  return (
    <Section id="futuro" className="pm-future" aria-labelledby="pm-future-title">
      <div className="pm-future__grid">
        <div className="pm-future__copy">
          <p className="pm-section-label">O futuro da PetMi</p>
          <h2 id="pm-future-title" className="pm-section-title">
            {site.future.headline}
          </h2>
          <p className="pm-section-lead">{site.future.description}</p>
          <Button href={site.instagram} variant="ghost-light" external>
            {site.future.cta}
          </Button>
        </div>
        <EcosystemOrbit />
      </div>
    </Section>
  );
}
