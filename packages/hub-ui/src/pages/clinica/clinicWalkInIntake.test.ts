import { describe, expect, it } from 'vitest';
import {
  clinicWalkInPrimaryCtaLabel,
  clinicWalkInRoutineHint,
  shouldShowClinicWalkInScheduleStep,
} from './clinicWalkInIntake';

describe('clinicWalkInIntake', () => {
  it('no modo start_now o CTA é Iniciar atendimento', () => {
    expect(
      clinicWalkInPrimaryCtaLabel({
        mode: 'start_now',
        submitting: false,
        usesAgendaWalkIn: true,
        entryKind: 'routine',
      }),
    ).toBe('Iniciar atendimento');
  });

  it('no modo start_now esconde o passo de agendar', () => {
    expect(
      shouldShowClinicWalkInScheduleStep({
        mode: 'start_now',
        entryKind: 'routine',
        hasScheduleHandler: true,
      }),
    ).toBe(false);
  });

  it('no modo queue mantém o passo de agendar em rotina', () => {
    expect(
      shouldShowClinicWalkInScheduleStep({
        mode: 'queue',
        entryKind: 'routine',
        hasScheduleHandler: true,
      }),
    ).toBe(true);
  });

  it('a dica do prontuário pede o serviço sem pré-selecionar item', () => {
    expect(clinicWalkInRoutineHint('start_now')).toMatch(/serviço clínico/i);
  });
});
