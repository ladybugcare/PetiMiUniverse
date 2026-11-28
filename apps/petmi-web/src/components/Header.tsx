import { useEffect, useState } from 'react';
import { site } from '../config/site';
import { Button } from './Button';
import { MobileNav } from './MobileNav';

export function Header() {
  const [scrolled, setScrolled] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [menuOpen]);

  useEffect(() => {
    document.body.style.overflow = menuOpen ? 'hidden' : '';
    return () => {
      document.body.style.overflow = '';
    };
  }, [menuOpen]);

  return (
    <header className={`pm-header${scrolled || menuOpen ? ' is-scrolled' : ''}`}>
      <div className="pm-container pm-header__inner">
        <a className="pm-logo" href={site.anchors.top} aria-label="PetMi — início">
          <img src="/brand/petmi-logo.svg" alt="PetMi" width={148} height={34} />
        </a>

        <nav className="pm-nav" aria-label="Principal">
          <a className="pm-nav-link" href={site.anchors.products}>
            Produtos
          </a>
          <a className="pm-nav-link" href={site.anchors.about}>
            Sobre nós
          </a>
          <Button href={site.products.hub.accessUrl} variant="primary">
            Acessar Hub
          </Button>
        </nav>

        <button
          type="button"
          className="pm-menu-toggle"
          aria-expanded={menuOpen}
          aria-controls="pm-mobile-menu"
          aria-label={menuOpen ? 'Fechar menu' : 'Abrir menu'}
          onClick={() => setMenuOpen((value) => !value)}
        >
          <span className="pm-menu-toggle__bars" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
        </button>
      </div>

      <div id="pm-mobile-menu">
        <MobileNav open={menuOpen} onClose={() => setMenuOpen(false)} />
      </div>
    </header>
  );
}
