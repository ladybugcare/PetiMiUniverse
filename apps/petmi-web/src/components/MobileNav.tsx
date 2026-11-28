import { site } from '../config/site';
import { Button } from './Button';

type MobileNavProps = {
  open: boolean;
  onClose: () => void;
};

export function MobileNav({ open, onClose }: MobileNavProps) {
  if (!open) return null;

  return (
    <div
      className="pm-mobile-nav"
      role="dialog"
      aria-modal="true"
      aria-label="Menu de navegação"
      onClick={onClose}
    >
      <div
        className="pm-mobile-panel"
        onClick={(event) => event.stopPropagation()}
      >
        <a href={site.anchors.products} onClick={onClose}>
          Produtos
        </a>
        <a href={site.anchors.about} onClick={onClose}>
          Sobre nós
        </a>
        <Button href={site.products.hub.accessUrl} variant="primary" onClick={onClose}>
          Acessar Hub
        </Button>
      </div>
    </div>
  );
}
