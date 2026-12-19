import { describe, expect, it } from 'vitest';
import {
  continueOpenClinicalPresencePath,
  describeOpenClinicalPresence,
  isPetOpenClinicalPresenceError,
  openClinicalPresenceFromError,
  parseOpenClinicalPresenceConflict,
  PET_OPEN_CLINICAL_CODE,
  petOpenClinicalPresenceMessage,
} from './petOpenClinicalPresence';

describe('petOpenClinicalPresence', () => {
  it('detecta code no body', () => {
    expect(
      isPetOpenClinicalPresenceError({
        message: 'Conflict',
        body: { code: PET_OPEN_CLINICAL_CODE, error: 'Este pet já possui um atendimento ou encaixe clínico em aberto.' },
      }),
    ).toBe(true);
  });

  it('detecta mensagem sem code', () => {
    expect(
      isPetOpenClinicalPresenceError({
        message: 'Este pet já possui um atendimento ou encaixe clínico em aberto. Finalize ou cancele o atual antes de registrar outro.',
      }),
    ).toBe(true);
  });

  it('ignora outros erros', () => {
    expect(isPetOpenClinicalPresenceError({ message: 'Pet inválido' })).toBe(false);
    expect(isPetOpenClinicalPresenceError(null)).toBe(false);
  });

  it('extrai mensagem do body', () => {
    expect(
      petOpenClinicalPresenceMessage({
        message: 'Conflict',
        body: { error: 'Mensagem da API' },
      }),
    ).toBe('Mensagem da API');
  });

  it('lê open_kind/open_id do 409 enriquecido', () => {
    const parsed = openClinicalPresenceFromError({
      body: {
        code: PET_OPEN_CLINICAL_CODE,
        error: 'Este pet já possui um atendimento ou encaixe clínico em aberto.',
        open_kind: 'encounter',
        open_id: 'enc-1',
        open_status: 'in_progress',
        hub_appointment_id: 'appt-1',
        title: 'Tosse',
        started_at: '2026-12-17T14:00:00.000Z',
        linked_hospitalization_id: null,
        linked_surgery_id: null,
        can_complete: true,
        can_cancel: true,
      },
    });
    expect(parsed?.open_kind).toBe('encounter');
    expect(parsed?.open_id).toBe('enc-1');
    expect(parsed?.can_complete).toBe(true);
  });

  it('lê GET de presença com kind/id', () => {
    const parsed = parseOpenClinicalPresenceConflict({
      kind: 'appointment',
      id: 'appt-open',
      status: 'checked_in',
      title: 'Encaixe',
      can_complete: false,
      can_cancel: true,
    });
    expect(parsed).toMatchObject({
      open_kind: 'appointment',
      open_id: 'appt-open',
      open_status: 'checked_in',
    });
  });

  it('monta o destino de continuar', () => {
    expect(
      continueOpenClinicalPresencePath({
        open_kind: 'encounter',
        open_id: 'enc-1',
        open_status: 'in_progress',
        hub_appointment_id: null,
        title: null,
        started_at: null,
        linked_hospitalization_id: null,
        linked_surgery_id: null,
        can_complete: false,
        can_cancel: true,
        cancel_block_reason: null,
        complete_block_reason: null,
      }),
    ).toBe('/hub/clinica/atendimentos/enc-1');

    expect(
      continueOpenClinicalPresencePath({
        open_kind: 'encounter',
        open_id: 'enc-1',
        open_status: 'in_progress',
        hub_appointment_id: null,
        title: null,
        started_at: null,
        linked_hospitalization_id: 'hosp-1',
        linked_surgery_id: null,
        can_complete: false,
        can_cancel: false,
        cancel_block_reason: 'internado',
        complete_block_reason: 'internado',
      }),
    ).toBe('/hub/clinica/internacoes/hosp-1');

    expect(
      continueOpenClinicalPresencePath({
        open_kind: 'appointment',
        open_id: 'appt-2',
        open_status: 'checked_in',
        hub_appointment_id: 'appt-2',
        title: null,
        started_at: null,
        linked_hospitalization_id: null,
        linked_surgery_id: null,
        can_complete: false,
        can_cancel: true,
        cancel_block_reason: null,
        complete_block_reason: null,
      }),
    ).toBe('/hub/clinica?start_appointment_id=appt-2');

    expect(
      continueOpenClinicalPresencePath({
        open_kind: 'appointment',
        open_id: 'appt-2',
        open_status: 'checked_in',
        hub_appointment_id: 'appt-2',
        title: 'Internação — diária · Maya',
        started_at: '2026-11-18T19:00:00+00:00',
        linked_hospitalization_id: null,
        linked_surgery_id: null,
        can_complete: false,
        can_cancel: true,
        cancel_block_reason: null,
        complete_block_reason: null,
      }),
    ).toBe('/hub/clinica?start_appointment_id=appt-2&date=2026-11-18');

    expect(
      continueOpenClinicalPresencePath({
        open_kind: 'encounter',
        open_id: 'enc-1',
        open_status: 'in_progress',
        hub_appointment_id: null,
        title: null,
        started_at: null,
        linked_hospitalization_id: null,
        linked_surgery_id: 'surg-1',
        can_complete: false,
        can_cancel: false,
        cancel_block_reason: 'cirurgia',
        complete_block_reason: 'cirurgia',
      }),
    ).toBe('/hub/clinica/cirurgias/surg-1');
  });

  it('descreve o item aberto', () => {
    expect(
      describeOpenClinicalPresence({
        open_kind: 'encounter',
        open_id: 'enc-1',
        open_status: 'waiting',
        hub_appointment_id: null,
        title: 'Retorno',
        started_at: null,
        linked_hospitalization_id: null,
        linked_surgery_id: null,
        can_complete: false,
        can_cancel: true,
        cancel_block_reason: null,
        complete_block_reason: null,
      }),
    ).toContain('atendimento aguardando');
  });
});
