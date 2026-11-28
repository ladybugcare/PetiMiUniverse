import { site } from '../config/site';
import { ComingSoonProductCard, HubProductCard } from './ProductCard';
import { Section } from './Section';

export function ProductsBento() {
  return (
    <Section id="produtos" className="pm-products" aria-labelledby="pm-products-title">
      <p className="pm-section-label">Ecossistema</p>
      <h2 id="pm-products-title" className="pm-section-title">
        {site.productsSection.title}
      </h2>
      <p className="pm-section-lead">{site.productsSection.description}</p>

      <div className="pm-bento">
        <HubProductCard product={site.products.hub} />
        <div className="pm-bento__secondary">
          <ComingSoonProductCard product={site.products.match} tone="match" />
          <ComingSoonProductCard product={site.products.shift} tone="shift" />
        </div>
      </div>
    </Section>
  );
}
