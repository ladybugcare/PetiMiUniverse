import type { GroomingDayBoardItem, GroomingSession } from '../../api/hubGroomingApi';
import {
  appointmentStatusForGroomingStage,
  itemBoardKey,
  type GroomingStage,
} from './groomingStages';

const WAITING_STAGES = new Set(['scheduled', 'checked_in', 'queued']);

export function applyGroomingSessionToBoardItem(
  item: GroomingDayBoardItem,
  session: Pick<GroomingSession, 'id' | 'grooming_stage'> & {
    paused_at?: string | null;
    priority?: number;
  },
): GroomingDayBoardItem {
  const stage = session.grooming_stage as GroomingStage;
  const appointmentStatus = appointmentStatusForGroomingStage(stage);
  return {
    ...item,
    kind: 'session',
    session_id: session.id,
    grooming_stage: stage,
    paused_at: session.paused_at !== undefined ? session.paused_at : (item.paused_at ?? null),
    priority: session.priority ?? item.priority,
    appointment_status: appointmentStatus ?? item.appointment_status,
    is_late: WAITING_STAGES.has(stage) ? item.is_late : false,
  };
}

export function applyGroomingConfirmToBoardItem(item: GroomingDayBoardItem): GroomingDayBoardItem {
  return {
    ...item,
    appointment_status: 'confirmed',
    grooming_stage: item.session_id ? item.grooming_stage : 'scheduled',
  };
}

export function patchGroomingBoardItems(
  items: GroomingDayBoardItem[],
  key: string,
  patch: (item: GroomingDayBoardItem) => GroomingDayBoardItem,
): GroomingDayBoardItem[] {
  return items.map((item) => (itemBoardKey(item) === key ? patch(item) : item));
}

export function patchGroomingBoardItemByKey(
  item: GroomingDayBoardItem | null,
  key: string,
  patch: (current: GroomingDayBoardItem) => GroomingDayBoardItem,
): GroomingDayBoardItem | null {
  if (!item || itemBoardKey(item) !== key) return item;
  return patch(item);
}
