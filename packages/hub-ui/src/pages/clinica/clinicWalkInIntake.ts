export type ClinicWalkInPanelMode = 'queue' | 'start_now';

export type ClinicWalkInSubmitPayload = {
  petId?: string | null;
  guardianId?: string | null;
  staffId?: string | null;
  complaint: string;
  hubServiceTypeId: string;
  entryKind: 'routine' | 'emergency';
  durationMinutes: number;
  careLocation?: {
    care_location_kind: 'own_unit' | 'partner_clinic';
    hub_partner_clinic_id: string | null;
  };
};

export function clinicWalkInPrimaryCtaLabel(opts: {
  mode: ClinicWalkInPanelMode;
  submitting: boolean;
  usesAgendaWalkIn: boolean;
  entryKind: 'routine' | 'emergency';
}): string {
  if (opts.submitting) return opts.mode === 'start_now' ? 'Abrindo…' : 'Registrando…';
  if (opts.mode === 'start_now') return 'Iniciar atendimento';
  if (opts.usesAgendaWalkIn) return 'Registrar encaixe na agenda';
  if (opts.entryKind === 'emergency') return 'Registrar urgência na fila';
  return 'Registrar na fila';
}

export function shouldShowClinicWalkInScheduleStep(opts: {
  mode: ClinicWalkInPanelMode;
  entryKind: 'routine' | 'emergency';
  hasScheduleHandler: boolean;
}): boolean {
  return opts.mode !== 'start_now' && opts.entryKind === 'routine' && opts.hasScheduleHandler;
}

export function clinicWalkInRoutineHint(mode: ClinicWalkInPanelMode): string {
  if (mode === 'start_now') {
    return 'Tutor e pet já estão selecionados. Escolha o serviço clínico para iniciar o atendimento.';
  }
  return 'Tutor e pet são obrigatórios. Escolha atender agora ou agendar outro horário.';
}
