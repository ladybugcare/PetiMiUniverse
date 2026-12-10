import React, { useEffect, useRef } from 'react';
import { Check, Minus } from 'lucide-react';
import {
  HUB_COMPARE_GROUPS,
  HUB_COMPARE_PLAN_COLUMNS,
  type HubCompareCell,
  type HubComparePlanSlug,
} from '../constants/hubPlanCompare';

function CellMark({ value }: { value: HubCompareCell }) {
  if (value === true) {
    return (
      <span className="hub-plans-compare__yes" title="Incluso">
        <Check size={16} strokeWidth={2.5} aria-hidden />
        <span className="visually-hidden">Incluso</span>
      </span>
    );
  }
  if (value === 'note') {
    return <span className="hub-plans-compare__note">Parcial</span>;
  }
  return (
    <span className="hub-plans-compare__no" title="Não incluso">
      <Minus size={16} strokeWidth={2.5} aria-hidden />
      <span className="visually-hidden">Não incluso</span>
    </span>
  );
}

function isCompareSlug(slug: string | null | undefined): slug is HubComparePlanSlug {
  return HUB_COMPARE_PLAN_COLUMNS.some((c) => c.slug === slug);
}

type Props = {
  id?: string;
  title?: string;
  lead?: string;
  className?: string;
  /** Plano selecionado na vitrine — destaca a coluna correspondente. */
  selectedSlug?: string | null;
};

const DEFAULT_LEAD =
  'Compare o que cada plano inclui. Recursos ainda não disponíveis comercialmente não aparecem aqui.';

/** Tabela comparativa dos 4 planos (6 grupos do redesenho comercial). */
const HubPlanCompareTable: React.FC<Props> = ({
  id = 'comparativo',
  title = 'Comparativo de funcionalidades',
  lead = DEFAULT_LEAD,
  className,
  selectedSlug = null,
}) => {
  const titleId = `${id}-title`;
  const scrollRef = useRef<HTMLDivElement>(null);
  const selectedHeadRef = useRef<HTMLTableCellElement>(null);
  const activeSlug = isCompareSlug(selectedSlug) ? selectedSlug : null;

  useEffect(() => {
    if (!activeSlug || !selectedHeadRef.current || !scrollRef.current) return;
    const head = selectedHeadRef.current;
    const scroller = scrollRef.current;
    // Garante que a coluna selecionada fique visível no scroll horizontal (mobile).
    const headLeft = head.offsetLeft;
    const headRight = headLeft + head.offsetWidth;
    const viewLeft = scroller.scrollLeft;
    const viewRight = viewLeft + scroller.clientWidth;
    if (headLeft < viewLeft + 8 || headRight > viewRight - 8) {
      head.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    }
  }, [activeSlug]);

  return (
    <section
      id={id}
      className={['hub-plans-compare', className].filter(Boolean).join(' ')}
      aria-labelledby={title ? titleId : undefined}
      aria-label={!title ? 'Comparativo de funcionalidades' : undefined}
      data-selected-plan={activeSlug || undefined}
    >
      {title ? <h2 id={titleId}>{title}</h2> : null}
      {lead ? <p className="hub-plans-compare__lead">{lead}</p> : null}
      <div className="hub-plans-compare__scroll" ref={scrollRef}>
        <table className="hub-plans-compare__table">
          <thead>
            <tr>
              <th scope="col">Recurso</th>
              {HUB_COMPARE_PLAN_COLUMNS.map((p) => {
                const selected = p.slug === activeSlug;
                return (
                  <th
                    key={p.slug}
                    scope="col"
                    ref={selected ? selectedHeadRef : undefined}
                    className={selected ? 'hub-plans-compare__col--selected' : undefined}
                    aria-current={selected ? 'true' : undefined}
                  >
                    <span className="hub-plans-compare__col-name">{p.name}</span>
                    {selected ? (
                      <span className="hub-plans-compare__col-badge">Selecionado</span>
                    ) : null}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {HUB_COMPARE_GROUPS.map((group) => (
              <React.Fragment key={group.title}>
                <tr className="hub-plans-compare__group">
                  <th scope="rowgroup">{group.title}</th>
                  {HUB_COMPARE_PLAN_COLUMNS.map((p) => (
                    <td
                      key={p.slug}
                      className={[
                        'hub-plans-compare__group-pad',
                        p.slug === activeSlug ? 'hub-plans-compare__col--selected' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      aria-hidden
                    />
                  ))}
                </tr>
                {group.rows.map((row) => (
                  <tr key={row.label}>
                    <th scope="row">
                      {row.label}
                      {row.note ? (
                        <span className="hub-plans-compare__footnote">{row.note}</span>
                      ) : null}
                    </th>
                    {HUB_COMPARE_PLAN_COLUMNS.map((p) => (
                      <td
                        key={p.slug}
                        className={p.slug === activeSlug ? 'hub-plans-compare__col--selected' : undefined}
                      >
                        <CellMark value={row.values[p.slug]} />
                      </td>
                    ))}
                  </tr>
                ))}
              </React.Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
};

export default HubPlanCompareTable;
