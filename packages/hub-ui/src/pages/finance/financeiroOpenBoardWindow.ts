import { addDays } from '../agenda/agendaModel';
import { formatYmd, parseIsoYmd, todayYmd } from '../../utils/hubCalendar';

/** Janela padrão do board "Tudo" no financeiro. Cobranças mais antigas ficam em "Tudo em aberto". */
export const FINANCEIRO_OPEN_BOARD_DAYS = 90;

export function financeiroOpenBoardFromYmd(today = todayYmd()): string {
  const cursor = parseIsoYmd(today) ?? new Date();
  return formatYmd(addDays(cursor, -(FINANCEIRO_OPEN_BOARD_DAYS - 1)));
}
