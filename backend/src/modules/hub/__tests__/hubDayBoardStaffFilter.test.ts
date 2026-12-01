import {
  dayBoardAssignedOrUnclaimedStaffOrFilter,
  matchesDayBoardStaffFilter,
} from '../hubDayBoardStaffFilter';

describe('hubDayBoardStaffFilter', () => {
  const STAFF = '0b14523f-5a1a-4a2d-9d0a-1150acece033';
  const OTHER = 'd35ea413-a61e-433c-ab99-6259167731e1';

  it('or filter inclui o vet e slots sem responsável', () => {
    expect(dayBoardAssignedOrUnclaimedStaffOrFilter(STAFF)).toBe(
      `hub_staff_member_id.eq.${STAFF},hub_staff_member_id.is.null`,
    );
  });

  it('sem filtro de staff: tudo passa', () => {
    expect(matchesDayBoardStaffFilter(null, null)).toBe(true);
    expect(matchesDayBoardStaffFilter(STAFF, undefined)).toBe(true);
  });

  it('filtro __na__: só sem responsável', () => {
    expect(matchesDayBoardStaffFilter(null, '__na__')).toBe(true);
    expect(matchesDayBoardStaffFilter(STAFF, '__na__')).toBe(false);
  });

  it('filtro do vet: meus + sem responsável; não os de outro', () => {
    expect(matchesDayBoardStaffFilter(null, STAFF)).toBe(true);
    expect(matchesDayBoardStaffFilter(STAFF, STAFF)).toBe(true);
    expect(matchesDayBoardStaffFilter(OTHER, STAFF)).toBe(false);
  });
});
