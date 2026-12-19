import React from 'react';
import { chargeCtaLabel, type BalcaoChargeItem } from './balcaoBoard';
import { chargeServiceLabel, formatBrl, petInitials } from './balcaoUi';

export type BalcaoChargeRowProps = {
  row: BalcaoChargeItem;
  busy: boolean;
  canCreateReceivable: boolean;
  compactTutor?: boolean;
  onOpen: (row: BalcaoChargeItem) => void;
};

const BalcaoChargeRow: React.FC<BalcaoChargeRowProps> = ({
  row,
  busy,
  canCreateReceivable,
  compactTutor = false,
  onOpen,
}) => {
  const amountLabel = formatBrl(row.amount);
  const tutor = row.guardian_name || 'Sem tutor';
  const service = chargeServiceLabel(row.label, row.pet_name);
  const kindLabel =
    row.kind === 'sem_comanda' ? 'Sem comanda' : row.kind === 'comanda_aberta' ? 'Comanda aberta' : 'A receber';
  const canOpen = !busy && canCreateReceivable;

  return (
    <li
      className="hub-balcao-row hub-balcao-row--charge"
      onClick={() => {
        if (canOpen) onOpen(row);
      }}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if ((e.key === 'Enter' || e.key === ' ') && canOpen) {
          e.preventDefault();
          onOpen(row);
        }
      }}
      role="button"
      tabIndex={canOpen ? 0 : -1}
      aria-label={`${row.pet_name} — ${kindLabel}${amountLabel ? ` — ${amountLabel}` : ''}`}
    >
      <div className="hub-balcao-row__main">
        <span className="hub-balcao-row__avatar hub-balcao-row__avatar--charge" aria-hidden>
          {petInitials(row.pet_name)}
        </span>
        <div className="hub-balcao-row__body">
          <div className="hub-balcao-row__top">
            <p className="hub-balcao-row__pet" title={row.pet_name}>
              {row.pet_name}
            </p>
            {amountLabel ? <span className="hub-balcao-row__amount">{amountLabel}</span> : null}
          </div>
          {!compactTutor ? (
            <p className="hub-balcao-row__tutor" title={tutor}>
              {tutor}
            </p>
          ) : null}
          <div className="hub-balcao-row__signal">
            <span className="hub-clientes__pill hub-clinic-queue__pill--waiting">{kindLabel}</span>
            <span className="hub-balcao-row__meta" title={service}>
              {service}
            </span>
          </div>
        </div>
      </div>

      <div
        className="hub-balcao-row__actions"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          className="hub-clientes__btn hub-clientes__btn--primary hub-clientes__btn--sm hub-balcao-row__cta"
          disabled={!canOpen}
          onClick={() => onOpen(row)}
        >
          {busy ? 'Abrindo…' : chargeCtaLabel(row.kind)}
        </button>
      </div>
    </li>
  );
};

export default BalcaoChargeRow;
