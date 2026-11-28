import { site } from '../config/site';
import { Section } from './Section';

export function About() {
  return (
    <Section id="sobre" className="pm-about" aria-labelledby="pm-about-title">
      <div className="pm-about__intro">
        <p className="pm-section-label">Sobre nós</p>
        <h2 id="pm-about-title" className="pm-section-title">
          {site.about.headline}
        </h2>
        <div className="pm-about__text">
          {site.about.paragraphs.map((paragraph) => (
            <p key={paragraph}>{paragraph}</p>
          ))}
        </div>
      </div>

      <ul className="pm-pillars">
        {site.about.pillars.map((pillar) => (
          <li key={pillar.title} className="pm-pillar">
            <h3>{pillar.title}</h3>
            <p>{pillar.text}</p>
          </li>
        ))}
      </ul>

      <aside className="pm-ladybug">
        <div className="pm-ladybug__mark" aria-hidden="true">
          <img src="/brand/petmi-mark.svg" alt="" width={36} height={36} />
        </div>
        <div>
          <p className="pm-ladybug__credit">{site.about.ladybugCredit}</p>
          <p className="pm-ladybug__detail">
            {site.about.ladybugDetail}{' '}
            <a href={site.ladybug} target="_blank" rel="noopener noreferrer">
              Conheça a Ladybug Labs
            </a>
          </p>
        </div>
      </aside>
    </Section>
  );
}
