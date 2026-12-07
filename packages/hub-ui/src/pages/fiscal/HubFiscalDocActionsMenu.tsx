import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MoreVertical } from 'lucide-react';

export type HubFiscalDocAction = {
  id: string;
  label: string;
  disabled?: boolean;
  danger?: boolean;
  onSelect: () => void;
};

type Props = {
  actions: HubFiscalDocAction[];
  ariaLabel?: string;
};

/** Menu ⋮ portalizado (mesmo padrão de Pets / Clientes). */
const HubFiscalDocActionsMenu: React.FC<Props> = ({
  actions,
  ariaLabel = 'Ações do documento',
}) => {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [menuFixedStyle, setMenuFixedStyle] = useState<React.CSSProperties | null>(null);

  const updateMenuPosition = useCallback(() => {
    const el = anchorRef.current;
    if (!el || typeof window === 'undefined') return;
    const r = el.getBoundingClientRect();
    setMenuFixedStyle({
      position: 'fixed',
      top: r.bottom + 4,
      right: window.innerWidth - r.right,
      left: 'auto',
      zIndex: 10000,
    });
  }, []);

  useLayoutEffect(() => {
    if (!open) {
      setMenuFixedStyle(null);
      return;
    }
    updateMenuPosition();
  }, [open, updateMenuPosition]);

  useEffect(() => {
    if (!open) return;
    const onScrollOrResize = () => updateMenuPosition();
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);
    return () => {
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
    };
  }, [open, updateMenuPosition]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      const t = e.target as Node;
      if (anchorRef.current?.contains(t)) return;
      if (menuRef.current?.contains(t)) return;
      setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  if (actions.length === 0) return null;

  return (
    <div className="hub-clientes__dropdown-wrap" ref={anchorRef} onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        className="hub-fiscal__icon-btn"
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={ariaLabel}
        onClick={() => setOpen((o) => !o)}
      >
        <MoreVertical size={18} />
      </button>
      {open &&
        typeof document !== 'undefined' &&
        menuFixedStyle &&
        createPortal(
          <div
            ref={menuRef}
            className="hub-clientes__dropdown-menu hub-clientes__dropdown-menu--portal"
            style={menuFixedStyle}
            role="menu"
          >
            {actions.map((action) => (
              <button
                key={action.id}
                type="button"
                className={`hub-clientes__dropdown-item${
                  action.danger ? ' hub-clientes__dropdown-item--danger' : ''
                }`}
                role="menuitem"
                disabled={action.disabled}
                onClick={() => {
                  if (action.disabled) return;
                  setOpen(false);
                  action.onSelect();
                }}
              >
                {action.label}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </div>
  );
};

export default HubFiscalDocActionsMenu;
