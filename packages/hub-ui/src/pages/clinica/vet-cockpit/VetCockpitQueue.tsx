import React from 'react';
import { AlertCircle, BedDouble, Clock, FlaskConical, Inbox, Pill, Scissors } from 'lucide-react';
import { HubRefreshingBanner } from '../../../components/HubLoading';
import type { DayBoardItem } from '../../../api/hubClinicalApi';
import { HubPetAvatar } from '../../../components/HubPetAvatar';
import {
  COCKPIT_QUEUE_GROUP_LABEL,
  cockpitQueueServiceLabel,
  formatQueueTime,
  groupCockpitQueue,
  isItemEmergency,
  isItemLate,
  itemKey,
  isDayBoardHospitalization,
  isDayBoardSurgery,
  itemOperationalStatus,
  itemStartsAt,
  VET_QUEUE_STATUS_LABEL,
  type CockpitQueueFilter,
} from './vetCockpitUtils';

type Props = {
  items: DayBoardItem[];
  selectedKey: string | null;
  onSelect: (item: DayBoardItem) => void;
  loading?: boolean;
  refreshing?: boolean;
  badgeHints?: Record<string, { examsAvailable?: boolean; rxDraft?: boolean; hospitalized?: boolean }>;
  filter?: CockpitQueueFilter;
  searchActive?: boolean;
  onClearFilters?: () => void;
};

function statusPillClass(status: string): string {
  if (status === 'in_progress') return 'vet-cockpit-queue__pill--progress';
  if (status === 'awaiting_exams') return 'vet-cockpit-queue__pill--exams';
  if (status === 'exams_returned') return 'vet-cockpit-queue__pill--returned';
  if (status === 'completed' || status === 'done') return 'vet-cockpit-queue__pill--done';
  if (status === 'checked_in') return 'vet-cockpit-queue__pill--checked';
  return 'vet-cockpit-queue__pill--waiting';
}

function queueItemTags(
  item: DayBoardItem,
  hints?: { examsAvailable?: boolean; rxDraft?: boolean; hospitalized?: boolean },
): Array<{ key: string; label: string; className: string }> {
  const tags: Array<{ key: string; label: string; className: string }> = [];
  if (isDayBoardSurgery(item)) {
    tags.push({ key: 'surgery', label: 'Cirurgia', className: 'vet-cockpit-queue__tag--surgery' });
  }
  if (isDayBoardHospitalization(item)) {
    tags.push({ key: 'hospital_slot', label: 'Internação', className: 'vet-cockpit-queue__tag--info' });
  }
  if (isItemEmergency(item)) {
    tags.push({ key: 'emergency', label: 'Emergência', className: 'vet-cockpit-queue__tag--emergency' });
  }
  if (isItemLate(item)) {
    tags.push({ key: 'late', label: 'Atrasado', className: 'vet-cockpit-queue__tag--late' });
  }
  if (hints?.examsAvailable) {
    tags.push({ key: 'exams', label: 'Exames prontos', className: 'vet-cockpit-queue__tag--info' });
  }
  if (hints?.rxDraft) {
    tags.push({ key: 'rx', label: 'Prescrição rascunho', className: 'vet-cockpit-queue__tag--info' });
  }
  if (hints?.hospitalized) {
    tags.push({ key: 'hospital', label: 'Internado', className: 'vet-cockpit-queue__tag--info' });
  }
  return tags;
}

const FILTER_EMPTY_LABEL: Record<Exclude<CockpitQueueFilter, 'tudo'>, string> = {
  restantes: 'Nenhum atendimento restante neste filtro.',
  atendimento: 'Nenhum pet em atendimento agora.',
  atrasados: 'Nenhum atendimento atrasado.',
  finalizados: 'Nenhum atendimento encerrado neste dia.',
};

const VetCockpitQueue: React.FC<Props> = ({
  items,
  selectedKey,
  onSelect,
  loading,
  refreshing,
  badgeHints,
  filter = 'tudo',
  searchActive = false,
  onClearFilters,
}) => {
  const groups = groupCockpitQueue(items);
  const showGroups = groups.length > 1;

  const emptyCopy = searchActive
    ? 'Nenhum pet ou tutor corresponde à busca.'
    : filter !== 'tudo'
      ? FILTER_EMPTY_LABEL[filter]
      : 'Nenhum atendimento na fila neste dia.';

  return (
    <div className="vet-cockpit-queue hub-loading-host">
      <h2 className="vet-cockpit-queue__title">
        Minha fila
        {items.length > 0 ? <span className="vet-cockpit-queue__count">{items.length}</span> : null}
      </h2>
      <HubRefreshingBanner show={Boolean(refreshing)} label="Atualizando fila…" />
      {loading && items.length === 0 ? (
        <p className="hub-clientes__muted">Carregando fila…</p>
      ) : items.length === 0 ? (
        <div className="vet-cockpit-queue__empty" role="status">
          <span className="vet-cockpit-queue__empty-icon" aria-hidden>
            <Inbox size={22} strokeWidth={1.75} />
          </span>
          <p className="vet-cockpit-queue__empty-title">
            {searchActive || filter !== 'tudo' ? 'Nada para mostrar' : 'Fila livre neste dia'}
          </p>
          <p className="vet-cockpit-queue__empty-text">{emptyCopy}</p>
          {(searchActive || filter !== 'tudo') && onClearFilters ? (
            <button type="button" className="hub-clientes__btn hub-clientes__btn--ghost hub-clientes__btn--sm" onClick={onClearFilters}>
              Limpar filtros
            </button>
          ) : null}
        </div>
      ) : (
        <div className="vet-cockpit-queue__groups">
          {groups.map((group) => (
            <section key={group.id} className="vet-cockpit-queue__group" aria-label={COCKPIT_QUEUE_GROUP_LABEL[group.id]}>
              {showGroups ? (
                <h3 className="vet-cockpit-queue__group-title">
                  {COCKPIT_QUEUE_GROUP_LABEL[group.id]}
                  <span className="vet-cockpit-queue__count">{group.items.length}</span>
                </h3>
              ) : null}
              <ul className="vet-cockpit-queue__list">
                {group.items.map((item) => {
                  const key = itemKey(item);
                  const st = itemOperationalStatus(item);
                  const petName = item.pet?.name || 'Sem pet';
                  const tutor = item.guardian?.full_name?.trim() || 'Sem tutor';
                  const svc = cockpitQueueServiceLabel(item);
                  const statusLabel =
                    isDayBoardSurgery(item) && st === 'in_progress'
                      ? 'Em cirurgia'
                      : VET_QUEUE_STATUS_LABEL[st] || st;
                  const time = formatQueueTime(itemStartsAt(item));
                  const hints = badgeHints?.[item.pet_id || key];
                  const selected = selectedKey === key;
                  const late = isItemLate(item);
                  const emergency = isItemEmergency(item);
                  const tags = queueItemTags(item, hints);
                  const done = st === 'completed' || st === 'done' || st === 'cancelled';

                  return (
                    <li key={key}>
                      <button
                        type="button"
                        className={[
                          'vet-cockpit-queue__item',
                          selected ? 'vet-cockpit-queue__item--selected' : '',
                          emergency ? 'vet-cockpit-queue__item--emergency' : late ? 'vet-cockpit-queue__item--late' : '',
                          done ? 'vet-cockpit-queue__item--done' : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                        onClick={() => onSelect(item)}
                        aria-current={selected ? 'true' : undefined}
                      >
                        <HubPetAvatar
                          name={petName}
                          avatarUrl={item.pet?.avatar_url}
                          className="vet-cockpit-queue__avatar"
                        />
                        <span className="vet-cockpit-queue__body">
                          <span className="vet-cockpit-queue__top">
                            <span className="vet-cockpit-queue__pet">{petName}</span>
                            <span className="vet-cockpit-queue__time">
                              <Clock size={12} strokeWidth={2} aria-hidden className="vet-cockpit-queue__time-icon" />
                              {time}
                            </span>
                          </span>
                          <span className="vet-cockpit-queue__meta-line">
                            {tutor}
                            {' · '}
                            {svc}
                          </span>
                          <span className="vet-cockpit-queue__tags" aria-label="Indicadores">
                            <span className={`vet-cockpit-queue__pill ${statusPillClass(st)}`}>{statusLabel}</span>
                            {tags.map((tag) => (
                              <span key={tag.key} className={`vet-cockpit-queue__tag ${tag.className}`}>
                                {tag.key === 'emergency' ? <AlertCircle size={12} aria-hidden /> : null}
                                {tag.key === 'late' ? <Clock size={12} aria-hidden /> : null}
                                {tag.key === 'exams' ? <FlaskConical size={12} aria-hidden /> : null}
                                {tag.key === 'rx' ? <Pill size={12} aria-hidden /> : null}
                                {tag.key === 'surgery' ? <Scissors size={12} aria-hidden /> : null}
                                {tag.key === 'hospital' || tag.key === 'hospital_slot' ? (
                                  <BedDouble size={12} aria-hidden />
                                ) : null}
                                {tag.label}
                              </span>
                            ))}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
};

export default VetCockpitQueue;
