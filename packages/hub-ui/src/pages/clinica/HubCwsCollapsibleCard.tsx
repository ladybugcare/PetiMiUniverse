import React, { useEffect, useId, useState } from 'react';
import {
  BookOpen,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  Coins,
  FileText,
  History,
  LayoutList,
  MessageSquare,
  Microscope,
  Paperclip,
  Stethoscope,
  Syringe,
  type LucideIcon,
} from 'lucide-react';

export const CWS_EXPAND_SECTION_EVENT = 'hub-cws-expand-section';
export const CWS_SECTION_CONTENT_EVENT = 'hub-cws-section-content';

const sectionContentSnapshot: Record<string, boolean> = {};

export function readCwsSectionContent(): Record<string, boolean> {
  return { ...sectionContentSnapshot };
}

export function clearCwsSectionContent() {
  for (const id of Object.keys(sectionContentSnapshot)) delete sectionContentSnapshot[id];
}

/** Informa ao menu lateral se a seção tem conteúdo registrado. */
export function reportCwsSectionContent(id: string, filled: boolean) {
  sectionContentSnapshot[id] = filled;
  window.dispatchEvent(new CustomEvent(CWS_SECTION_CONTENT_EVENT, { detail: { id, filled } }));
}

export function useCwsSectionContentReport(id: string, filled: boolean) {
  useEffect(() => {
    reportCwsSectionContent(id, filled);
  }, [id, filled]);
}

export function requestCwsSectionExpand(id: string) {
  window.dispatchEvent(new CustomEvent(CWS_EXPAND_SECTION_EVENT, { detail: { id } }));
}

export function useCwsSectionExpandRequest(id: string | undefined, expand: () => void) {
  useEffect(() => {
    if (!id) return;
    const onRequest = (event: Event) => {
      const requested = (event as CustomEvent<{ id?: string }>).detail?.id;
      if (requested === id) expand();
    };
    window.addEventListener(CWS_EXPAND_SECTION_EVENT, onRequest);
    return () => window.removeEventListener(CWS_EXPAND_SECTION_EVENT, onRequest);
  }, [id, expand]);
}

const SECTION_ICONS: Record<string, LucideIcon> = {
  'sec-resumo': LayoutList,
  'sec-anamnese': ClipboardList,
  'sec-exame': Stethoscope,
  'sec-diagnostico': Microscope,
  'sec-evolucao': MessageSquare,
  'sec-aplicado': Syringe,
  'sec-servicos': Coins,
  'sec-carteirinha': BookOpen,
  'sec-solicitacoes': FileText,
  'sec-anexos': Paperclip,
  'sec-historico': History,
};

export function HubCwsCardHeader({
  title,
  extra,
  expanded,
  onToggle,
  bodyId,
  sectionId,
}: {
  title: React.ReactNode;
  extra?: React.ReactNode;
  expanded: boolean;
  onToggle: () => void;
  bodyId: string;
  sectionId?: string;
}) {
  const sectionName = typeof title === 'string' ? `: ${title}` : '';
  const Icon = sectionId ? SECTION_ICONS[sectionId] : undefined;
  return (
    <div className="hub-cws-card__head">
      <div className="hub-cws-card__heading">
        {Icon ? (
          <span className="hub-cws-card__icon" aria-hidden>
            <Icon size={17} strokeWidth={2} />
          </span>
        ) : null}
        <h2 className="hub-cws-card__title">{title}</h2>
      </div>
      <div className="hub-cws-card__head-actions">
        {extra}
        <button
          type="button"
          className="hub-cws-collapse-btn"
          aria-expanded={expanded}
          aria-controls={bodyId}
          aria-label={expanded ? `Recolher seção${sectionName}` : `Expandir seção${sectionName}`}
          title={expanded ? 'Recolher seção' : 'Expandir seção'}
          onClick={onToggle}
        >
          {expanded ? <ChevronUp size={18} strokeWidth={2.25} /> : <ChevronDown size={18} strokeWidth={2.25} />}
        </button>
      </div>
    </div>
  );
}

export function HubCwsCollapsibleCard({
  id,
  title,
  extra,
  description,
  className,
  children,
}: {
  id?: string;
  title: React.ReactNode;
  extra?: React.ReactNode;
  description?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}) {
  const [expanded, setExpanded] = useState(true);
  const reactId = useId();
  const bodyId = `${id ?? 'cws-card'}-body-${reactId}`;
  const expand = React.useCallback(() => setExpanded(true), []);
  useCwsSectionExpandRequest(id, expand);

  return (
    <section
      id={id}
      className={`hub-cws-section hub-cws-card${className ? ` ${className}` : ''}${expanded ? '' : ' hub-cws-card--collapsed'}`}
    >
      <HubCwsCardHeader
        title={title}
        extra={extra}
        expanded={expanded}
        onToggle={() => setExpanded((v) => !v)}
        bodyId={bodyId}
        sectionId={id}
      />
      <div id={bodyId} hidden={!expanded}>
        {description ? <p className="hub-cws-card__lead">{description}</p> : null}
        {children}
      </div>
    </section>
  );
}
