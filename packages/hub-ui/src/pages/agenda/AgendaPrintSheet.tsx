import React from 'react';
import type { HubAgendaCalendarBlock } from '../../api/hubAgendaApi';
import { formatGeneratedAtPt } from '../../components/print/printUtils';
import { monthMatrix, type AgendaAppointment, type AgendaView } from './agendaModel';
import {
  AGENDA_PRINT_GROUP_LABEL,
  appointmentCountLabel,
  buildPrintDays,
  formatPrintDayTitle,
  formatPrintTimeRange,
  groupAppointmentsForPrint,
  printGroupKey,
  printNotes,
  printPetDetails,
  printPickupLabel,
  printProfessionalResource,
  printServiceLabel,
  printServiceWithPickup,
  printStatusLabel,
  printTitleForView,
  printUnitLabel,
  toPrintYmd,
  type AgendaPrintColumn,
  type AgendaPrintDay,
  type AgendaPrintOptions,
} from './agendaPrintModel';
import './agenda-print.css';

export type AgendaPrintSheetProps = {
  view: AgendaView;
  cursorDate: Date;
  weekStart: Date;
  appointments: AgendaAppointment[];
  clinicName: string;
  periodLabel: string;
  filterSummary: string | null;
  options: AgendaPrintOptions;
  calendarBlocks?: HubAgendaCalendarBlock[];
  resourceNames?: Map<string, string>;
};

function blockLabel(block: HubAgendaCalendarBlock): string {
  if (block.kind === 'holiday') return block.label?.trim() ? `Feriado: ${block.label}` : 'Feriado';
  return block.label?.trim() || 'Bloqueio';
}

function hasColumn(options: AgendaPrintOptions, column: AgendaPrintColumn) {
  return options.columns.includes(column);
}

function AppointmentTable({
  appointments,
  options,
  showProfessional,
}: {
  appointments: AgendaAppointment[];
  options: AgendaPrintOptions;
  showProfessional: boolean;
}) {
  const check = hasColumn(options, 'check');
  const details = hasColumn(options, 'details');
  const behavior = hasColumn(options, 'behavior');
  const pickup = hasColumn(options, 'pickup');
  const notes = hasColumn(options, 'notes');
  const unit = hasColumn(options, 'unit');

  return (
    <div className="hub-agenda-print__table-wrap">
      <table className="hub-agenda-print__table">
        <thead>
          <tr>
            {check ? (
              <th className="hub-agenda-print__check" aria-label="Marcação">
                ✓
              </th>
            ) : null}
            <th>Horário</th>
            <th>Pet</th>
            {details ? <th>Porte e pelagem</th> : null}
            {behavior ? <th>Comportamento</th> : null}
            <th>Tutor</th>
            <th>Serviço</th>
            {pickup ? <th>Leva e traz</th> : null}
            {showProfessional ? <th>Profissional / recurso</th> : null}
            {unit ? <th>Unidade</th> : null}
            <th>Status</th>
            {notes ? <th>Observações</th> : null}
          </tr>
        </thead>
        <tbody>
          {appointments.map((a) => (
            <tr key={a.id}>
              {check ? (
                <td className="hub-agenda-print__check">
                  <span className="hub-agenda-print__box" aria-hidden />
                </td>
              ) : null}
              <td className="hub-agenda-print__time">{formatPrintTimeRange(a)}</td>
              <td>{a.petName || '—'}</td>
              {details ? <td>{printPetDetails(a) || '—'}</td> : null}
              {behavior ? <td>{(a.petBehaviorTags ?? []).join(', ') || '—'}</td> : null}
              <td>{a.guardianName || '—'}</td>
              <td>{pickup ? printServiceLabel(a) : printServiceWithPickup(a)}</td>
              {pickup ? <td>{printPickupLabel(a) || '—'}</td> : null}
              {showProfessional ? <td>{printProfessionalResource(a)}</td> : null}
              {unit ? <td>{printUnitLabel(a) || '—'}</td> : null}
              <td>{printStatusLabel(a)}</td>
              {notes ? <td className="hub-agenda-print__notes">{printNotes(a) || '—'}</td> : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function GridEntry({ a }: { a: AgendaAppointment }) {
  return (
    <div className="hub-agenda-print__grid-entry">
      <span className="hub-agenda-print__grid-time">{formatPrintTimeRange(a)}</span>{' '}
      <strong>{a.petName || '—'}</strong>
      <span> · {printServiceWithPickup(a)}</span>
      {a.guardianName && a.guardianName !== '—' ? (
        <span className="hub-agenda-print__muted"> · {a.guardianName}</span>
      ) : null}
    </div>
  );
}

function DayGrid({
  day,
  options,
  resourceNames,
}: {
  day: AgendaPrintDay;
  options: AgendaPrintOptions;
  resourceNames: Map<string, string>;
}) {
  const groups = groupAppointmentsForPrint(day.appointments, options.groupBy, resourceNames);
  const times = [...new Set(day.appointments.map((a) => a.start.getTime()))].sort((a, b) => a - b);
  if (groups.length === 0) {
    return <p className="hub-agenda-print__empty">Nenhum agendamento neste dia.</p>;
  }
  return (
    <div className="hub-agenda-print__table-wrap">
      <table className="hub-agenda-print__table hub-agenda-print__grid">
        <thead>
          <tr>
            <th className="hub-agenda-print__time">Horário</th>
            {groups.map((g) => (
              <th key={g.key}>{g.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {times.map((time) => (
            <tr key={time}>
              <td className="hub-agenda-print__time">
                {new Date(time).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
              </td>
              {groups.map((g) => {
                const items = g.appointments.filter((a) => a.start.getTime() === time);
                return (
                  <td key={g.key}>
                    {items.map((a) => (
                      <div key={a.id} className="hub-agenda-print__grid-entry">
                        <strong>{a.petName || '—'}</strong>
                        <span> · {printServiceWithPickup(a)}</span>
                        <div className="hub-agenda-print__muted">
                          {[
                            a.guardianName && a.guardianName !== '—' ? a.guardianName : null,
                            formatPrintTimeRange(a),
                            printStatusLabel(a),
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </div>
                      </div>
                    ))}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function WeekGrid({
  days,
  options,
  resourceNames,
  blocksByDay,
}: {
  days: AgendaPrintDay[];
  options: AgendaPrintOptions;
  resourceNames: Map<string, string>;
  blocksByDay: Map<string, HubAgendaCalendarBlock>;
}) {
  const all = days.flatMap((d) => d.appointments);
  const groups = groupAppointmentsForPrint(all, options.groupBy, resourceNames);
  if (groups.length === 0 && blocksByDay.size === 0) {
    return <p className="hub-agenda-print__empty">Nenhum agendamento nesta semana.</p>;
  }
  const rows = groups.length > 0 ? groups : [{ key: '__empty__', label: '—', appointments: [] }];
  return (
    <div className="hub-agenda-print__table-wrap">
      <table className="hub-agenda-print__table hub-agenda-print__grid">
        <thead>
          <tr>
            <th>{AGENDA_PRINT_GROUP_LABEL[options.groupBy].replace(/^./, (c) => c.toUpperCase())}</th>
            {days.map((d) => (
              <th key={d.ymd}>
                {d.date.toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit' })}
                {blocksByDay.get(d.ymd) ? (
                  <div className="hub-agenda-print__block">{blockLabel(blocksByDay.get(d.ymd)!)}</div>
                ) : null}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((g) => (
            <tr key={g.key}>
              <th scope="row" className="hub-agenda-print__row-head">
                {g.label}
              </th>
              {days.map((d) => {
                const items = d.appointments.filter(
                  (a) => printGroupKey(a, options.groupBy) === g.key,
                );
                return (
                  <td key={d.ymd}>
                    {items.map((a) => (
                      <GridEntry key={a.id} a={a} />
                    ))}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function MonthGrid({
  cursorDate,
  days,
  blocksByDay,
}: {
  cursorDate: Date;
  days: AgendaPrintDay[];
  blocksByDay: Map<string, HubAgendaCalendarBlock>;
}) {
  const byDay = new Map(days.map((d) => [d.ymd, d.appointments]));
  const weeks = monthMatrix(cursorDate);
  const month = cursorDate.getMonth();
  const names = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'];
  return (
    <div className="hub-agenda-print__table-wrap">
      <table className="hub-agenda-print__table hub-agenda-print__grid hub-agenda-print__month">
        <thead>
          <tr>
            {names.map((n) => (
              <th key={n}>{n}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weeks.map((week, wi) => (
            <tr key={wi}>
              {week.map((date) => {
                const ymd = toPrintYmd(date);
                const inMonth = date.getMonth() === month;
                const items = inMonth ? byDay.get(ymd) ?? [] : [];
                const block = inMonth ? blocksByDay.get(ymd) : undefined;
                return (
                  <td key={ymd} className={inMonth ? undefined : 'hub-agenda-print__outside'}>
                    <div className="hub-agenda-print__month-day">{date.getDate()}</div>
                    {block ? <div className="hub-agenda-print__block">{blockLabel(block)}</div> : null}
                    {items.map((a) => (
                      <div key={a.id} className="hub-agenda-print__grid-entry">
                        <span className="hub-agenda-print__grid-time">
                          {a.start.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
                        </span>{' '}
                        <strong>{a.petName || '—'}</strong>
                        <span> · {printServiceWithPickup(a)}</span>
                      </div>
                    ))}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function AgendaPrintSheet({
  view,
  cursorDate,
  weekStart,
  appointments,
  clinicName,
  periodLabel,
  filterSummary,
  options,
  calendarBlocks = [],
  resourceNames = new Map(),
}: AgendaPrintSheetProps) {
  const days = buildPrintDays(view, cursorDate, appointments, weekStart);
  const periodKeys = new Set(days.map((d) => d.ymd));
  const blocksByDay = new Map<string, HubAgendaCalendarBlock>();
  for (const block of calendarBlocks) {
    if (periodKeys.has(block.block_date)) blocksByDay.set(block.block_date, block);
  }

  const multiDay = view !== 'day';
  const grouped = options.layout === 'grouped';
  const showProfessionalColumn = !(grouped && options.groupBy === 'professional');
  const sectionBreak = options.pagePerSection ? ' hub-agenda-print__section--page' : '';

  const listDays = days.filter(
    (d) => d.appointments.length > 0 || blocksByDay.has(d.ymd) || !multiDay,
  );

  let body: React.ReactNode;

  if (options.layout === 'grid') {
    if (view === 'day') {
      const day = days[0];
      body = (
        <>
          {day && blocksByDay.get(day.ymd) ? (
            <p className="hub-agenda-print__block">{blockLabel(blocksByDay.get(day.ymd)!)}</p>
          ) : null}
          {day ? <DayGrid day={day} options={options} resourceNames={resourceNames} /> : null}
        </>
      );
    } else if (view === 'week') {
      body = (
        <WeekGrid
          days={days}
          options={options}
          resourceNames={resourceNames}
          blocksByDay={blocksByDay}
        />
      );
    } else {
      body = <MonthGrid cursorDate={cursorDate} days={days} blocksByDay={blocksByDay} />;
    }
  } else if (appointments.length === 0 && blocksByDay.size === 0) {
    body = <p className="hub-agenda-print__empty">Nenhum agendamento com os filtros selecionados.</p>;
  } else if (grouped && !multiDay) {
    const groups = groupAppointmentsForPrint(appointments, options.groupBy, resourceNames);
    body = (
      <>
        {days[0] && blocksByDay.get(days[0].ymd) ? (
          <p className="hub-agenda-print__block">{blockLabel(blocksByDay.get(days[0].ymd)!)}</p>
        ) : null}
        {groups.map((g) => (
          <section key={g.key} className={`hub-agenda-print__section${sectionBreak}`}>
            <h2 className="hub-agenda-print__section-title">
              {g.label}{' '}
              <span className="hub-agenda-print__muted">· {appointmentCountLabel(g.appointments.length)}</span>
            </h2>
            <AppointmentTable
              appointments={g.appointments}
              options={options}
              showProfessional={showProfessionalColumn}
            />
          </section>
        ))}
      </>
    );
  } else {
    body = listDays.map((day) => {
      const block = blocksByDay.get(day.ymd);
      const groups = grouped
        ? groupAppointmentsForPrint(day.appointments, options.groupBy, resourceNames)
        : null;
      return (
        <section
          key={day.ymd}
          className={`hub-agenda-print__section${multiDay ? sectionBreak : ''}`}
        >
          {multiDay ? (
            <h2 className="hub-agenda-print__section-title">
              {formatPrintDayTitle(day.date)}{' '}
              <span className="hub-agenda-print__muted">· {appointmentCountLabel(day.appointments.length)}</span>
            </h2>
          ) : null}
          {block ? <p className="hub-agenda-print__block">{blockLabel(block)}</p> : null}
          {day.appointments.length === 0 ? (
            <p className="hub-agenda-print__empty">Nenhum agendamento.</p>
          ) : groups ? (
            groups.map((g) => (
              <div
                key={g.key}
                className={`hub-agenda-print__subgroup${!multiDay && options.pagePerSection ? ' hub-agenda-print__section--page' : ''}`}
              >
                <h3 className="hub-agenda-print__subgroup-title">
                  {g.label}{' '}
                  <span className="hub-agenda-print__muted">
                    · {appointmentCountLabel(g.appointments.length)}
                  </span>
                </h3>
                <AppointmentTable
                  appointments={g.appointments}
                  options={options}
                  showProfessional={showProfessionalColumn}
                />
              </div>
            ))
          ) : (
            <AppointmentTable
              appointments={day.appointments}
              options={options}
              showProfessional
            />
          )}
        </section>
      );
    });
  }

  return (
    <article className="hub-agenda-print__sheet">
      <header className="hub-agenda-print__header">
        <p className="hub-agenda-print__clinic">{clinicName || 'Clínica'}</p>
        <h1 className="hub-agenda-print__title">{printTitleForView(view)}</h1>
        <p className="hub-agenda-print__meta">
          {periodLabel}
          {' · '}
          {appointmentCountLabel(appointments.length)}
          {' · '}
          Gerado em {formatGeneratedAtPt()}
          {filterSummary ? ` · ${filterSummary}` : null}
        </p>
        {grouped || options.layout === 'grid' ? (
          <p className="hub-agenda-print__meta">
            Organização por {AGENDA_PRINT_GROUP_LABEL[options.groupBy]}
          </p>
        ) : null}
      </header>
      {body}
      <style>{`@media print { @page { size: A4 ${options.orientation}; margin: 10mm; } }`}</style>
    </article>
  );
}

export default AgendaPrintSheet;
