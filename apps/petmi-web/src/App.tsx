import { About } from './components/About';
import { Footer } from './components/Footer';
import { Future } from './components/Future';
import { Header } from './components/Header';
import { Hero } from './components/Hero';
import { ProductsBento } from './components/ProductsBento';
import { usePrefersReducedMotion } from './hooks/usePrefersReducedMotion';

export default function App() {
  const reducedMotion = usePrefersReducedMotion();

  return (
    <div
      className="pm-shell"
      id="topo"
      data-reduced-motion={reducedMotion ? 'true' : 'false'}
    >
      <a className="pm-skip-link" href="#conteudo">
        Ir para o conteúdo
      </a>
      <Header />
      <main id="conteudo">
        <Hero />
        <ProductsBento />
        <About />
        <Future />
      </main>
      <Footer />
    </div>
  );
}
