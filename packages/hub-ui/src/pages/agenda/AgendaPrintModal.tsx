import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Printer, X } from 'lucide-react';
import { getStoredClinicId } from '@petimi/web-core';
import { hubAgendaApi, type HubAgendaCalendarBlock } from '../../api/hubAgendaApi';
import { useHubClinicDisplayName } from '../../components/print/printUtils';
import type { AgendaAppointment, AgendaGroupMode, AgendaView } from './agendaModel';
import { AgendaPrintOptionsBar } from './AgendaPrintOptionsBar';
import { AgendaPrintSheet } from './AgendaPrintSheet';
import {
  loadAgendaPrintOptions,
  printTitleForView,
  saveAgendaPrintOptions,
  toPrintYmd,
  type AgendaPrintOptions,
} from './agendaPrintModel';
import './agenda-print.css';

export type AgendaPrintModalProps = {
  open: boolean;
  onClose: () => void;
  view: AgendaView;
  cursorDate: Date;
  weekStart: Date;
  appointments: AgendaAppointment[];
  groupMode: AgendaGroupMode;
  periodLabel: string;
  filterSummary: string | null;
  clinicName?: string;
  resourceNames: Map<string, string>;
};

export function AgendaPrintModal({
  open,
  onClose,
  view,
  cursorDate,
  weekStart,
  appointments,
  groupMode,
  periodLabel,
  filterSummary,
  clinicName,
  resourceNames,
}: AgendaPrintModalProps) {
  const fetchedName = useHubClinicDisplayName();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [options, setOptions] = useState<AgendaPrintOptions>(() => loadAgendaPrintOptions(groupMode));
  const [blocks, setBlocks] = useState<HubAgendaCalendarBlock[]>([]);

  useEffect(() => {
    if (!open) return;
    setOptions({ ...loadAgendaPrintOptions(groupMode), groupBy: groupMode });
  }, [open, groupMode]);

  useEffect(() => {
    saveAgendaPrintOptions(options);
  }, [options]);

  useEffect(() => {
    if (!open) return;
    document.body.classList.add('hub-agenda-printing');
    const previous = document.activeElement as HTMLElement | null;
    dialogRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.body.classList.remove('hub-agenda-printing');
      document.removeEventListener('keydown', onKey);
      previous?.focus?.();
    };
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    const clinicId = getStoredClinicId();
    if (!clinicId) return;
    let from: Date;
    let to: Date;
    if (view === 'day') {
      from = cursorDate;
      to = cursorDate;
    } else if (view === 'week') {
      from = weekStart;
      to = new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + 6);
    } else {
      from = new Date(cursorDate.getFullYear(), cursorDate.getMonth(), 1);
      to = new Date(cursorDate.getFullYear(), cursorDate.getMonth() + 1, 0);
    }
    let cancelled = false;
    void hubAgendaApi
      .listCalendarBlocks(clinicId, toPrintYmd(from), toPrintYmd(to))
      .then((res) => {
        if (!cancelled) setBlocks(res.blocks ?? []);
      })
      .catch(() => {
        if (!cancelled) setBlocks([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, view, cursorDate, weekStart]);

  if (!open) return null;

  return createPortal(
    <div
      className="hub-agenda-print-overlay"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="hub-agenda-print-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={`Imprimir ${printTitleForView(view).toLowerCase()}`}
        tabIndex={-1}
      >
        <div className="hub-agenda-print-dialog__header hub-agenda-print-no-print">
          <div>
            <h2 className="hub-agenda-print-dialog__title">Imprimir {printTitleForView(view).toLowerCase()}</h2>
            <p className="hub-agenda-print-dialog__subtitle">
              {periodLabel}. A prévia usa os atendimentos e os filtros que estão na agenda.
            </p>
          </div>
          <button type="button" className="hub-agenda-print-dialog__close" onClick={onClose} aria-label="Fechar">
            <X size={18} />
          </button>
        </div>

        <div className="hub-agenda-print-dialog__body">
          <AgendaPrintOptionsBar
            options={options}
            onChange={setOptions}
            multiDay={view !== 'day'}
          />
          <AgendaPrintSheet
            view={view}
            cursorDate={cursorDate}
            weekStart={weekStart}
            appointments={appointments}
            clinicName={clinicName?.trim() || fetchedName}
            periodLabel={periodLabel}
            filterSummary={filterSummary}
            options={options}
            calendarBlocks={blocks}
            resourceNames={resourceNames}
          />
        </div>

        <div className="hub-agenda-print-dialog__footer hub-agenda-print-no-print">
          <p className="hub-agenda-print-dialog__hint">
            No diálogo de impressão, escolha a impressora ou “Salvar como PDF”.
          </p>
          <button type="button" className="hub-clientes__btn hub-clientes__btn--ghost" onClick={onClose}>
            Fechar
          </button>
          <button
            type="button"
            className="hub-clientes__btn hub-clientes__btn--primary hub-agenda-print-dialog__print"
            onClick={() => window.print()}
          >
            <Printer size={16} aria-hidden />
            Imprimir ou salvar PDF
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export default AgendaPrintModal;
