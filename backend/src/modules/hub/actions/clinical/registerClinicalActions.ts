import { z } from 'zod';
import { supabaseAdmin } from '../../../../config/supabase';
import { registerAction } from '../registry';
import {
  createConfirmation,
  consumeConfirmation,
  expireConfirmation,
  getConfirmation,
  releaseConfirmation,
} from '../confirmationStore';
import { findOpenEncounterByPetName } from './encounterClinicalPatch';
import {
  isPetmiMcpClinicalEnabled,
  isPetmiMcpClinicalHubApprovalRequired,
  isPetmiMcpUiEnabled,
} from '../../../integrations/mcp/mcpFeatureFlags';
import { confirmationApprovalUrl } from '../../../integrations/oauth/confirmUi';
import { buildClinicalSavePreview } from '../../clinical/clinicalSavePreview';
import {
  applyClinicalOperations,
  diffClinicalDocuments,
  documentFromEncounter,
  type ClinicalOperation,
} from '../../clinical/clinicalOperations';
import { writeClinicalEncounter } from '../../clinical/encounterClinicalWriteService';
import { clinicalFieldCatalogForMcp } from '../../clinical/clinicalFieldCatalog';
import { normalizeChatgptOperations } from '../../clinical/clinicalNormalize';
import {
  createClinicalContext,
  getBoundDraft,
  invalidateDraftChallenges,
  listOpenDrafts,
  markDraftSaved,
  saveDraftOperations,
  touchDraft,
} from '../../clinical/clinicalDraftStore';
import { listActiveHospitalizationCensus } from './hospitalizationCensus';
import { listActiveClinicalEncounters } from './activeEncounters';
import { loadHospitalizationChart } from './hospitalizationChart';
import {
  applyHospitalizationDose,
  applyHospitalizationEvent,
  confirmHospitalizationWrite,
  HOSPITALIZATION_EVENT_KINDS,
  hospitalizationWriteCatalog,
  previewHospitalizationDose,
  previewHospitalizationEvent,
  stableHospitalizationPayload,
} from './hospitalizationWrites';
import {
  applyExamRequests,
  applyPrescriptionItems,
  applyReferral,
  listEncounterSolicitations,
  previewExamRequests,
  previewPrescriptionItems,
  previewReferral,
  type ExamRequestInput,
  type PrescriptionItemInput,
  type ReferralInput,
  type SolicitationTargetInput,
} from './clinicalSolicitacoes';
import type { ActionContext, ActionResult } from '../types';

export const CLINICAL_IDS = {
  getActive: 'clinical.get_active_encounter',
  openContext: 'clinical.open_context',
  listDrafts: 'clinical.list_drafts',
  getDraft: 'clinical.get_draft',
  patchDraft: 'clinical.patch_draft',
  prepareSave: 'clinical.prepare_save',
  confirmSave: 'clinical.confirm_save',
  cancelSave: 'clinical.cancel_save',
  prepareLegacy: 'clinical.prepare_anamnesis_draft',
  confirmLegacy: 'clinical.confirm_save_anamnesis',
  listPrevious: 'clinical.list_previous_encounters',
  weightHistory: 'clinical.get_weight_history',
  listExams: 'clinical.list_exams',
  listPrescriptions: 'clinical.list_prescriptions',
  listActiveEncounters: 'clinical.list_active_encounters',
  listHospitalizations: 'clinical.list_hospitalizations',
  getHospitalization: 'clinical.get_hospitalization',
  recordHospitalizationEvent: 'clinical.record_hospitalization_event',
  cancelHospitalizationEvent: 'clinical.cancel_hospitalization_event',
  completeHospitalizationDose: 'clinical.complete_hospitalization_dose',
  cancelHospitalizationDose: 'clinical.cancel_hospitalization_dose',
  listSolicitations: 'clinical.list_solicitations',
  addPrescriptionItems: 'clinical.add_prescription_items',
  cancelPrescriptionItems: 'clinical.cancel_prescription_items',
  addExamRequests: 'clinical.add_exam_requests',
  cancelExamRequests: 'clinical.cancel_exam_requests',
  addReferral: 'clinical.add_referral',
  cancelReferral: 'clinical.cancel_referral',
} as const;

const solicitationTargetSchema = z.object({
  pet_name: z.string().min(1).optional(),
  encounter_id: z.string().uuid().optional(),
  context_id: z.string().uuid().optional(),
  draft_id: z.string().uuid().optional(),
});

const prescriptionItemSchema = z.object({
  medication_name: z.string().trim().min(1).max(200),
  presentation: z.string().trim().max(200).optional(),
  concentration: z.string().trim().max(200).optional(),
  quantity: z.string().trim().max(200).optional(),
  posology: z.string().trim().max(2000).optional(),
  dosage: z.string().trim().max(200).optional(),
  frequency: z.string().trim().max(2000).optional(),
  duration: z.string().trim().max(200).optional(),
  instructions: z.string().trim().max(2000).optional(),
  use_route: z.string().trim().max(200).optional(),
});

const examRequestSchema = z.object({
  exam_type: z.string().trim().min(1).max(300),
  lab_kind: z.string().trim().max(40).optional().describe('internal ou external. Externo é só a guia de solicitação.'),
  lab_name: z.string().trim().max(300).optional(),
  urgency: z.enum(['routine', 'urgent']).optional(),
  clinical_indication: z.string().trim().max(4000).optional(),
  fasting_required: z.boolean().optional(),
  collection_instructions: z.string().trim().max(4000).optional(),
  notes: z.string().trim().max(4000).optional(),
});

function sameStable(a: unknown, b: unknown): boolean {
  return stableHospitalizationPayload(a ?? null) === stableHospitalizationPayload(b ?? null);
}

const clinicalOpSchema = z.object({
  op: z.enum(['append', 'replace', 'clear', 'add', 'remove']),
  path: z.string().min(1),
  value: z.unknown().optional(),
});

const boundIdSchema = z.object({
  context_id: z.string().uuid().optional(),
  draft_id: z.string().uuid().optional(),
});

let registered = false;

export function resetClinicalActionsRegistrationForTests(): void {
  registered = false;
}

function clinicalOff(): ActionResult {
  return {
    status: 'forbidden',
    message: 'As ferramentas clínicas do assistente estão desligadas.',
  };
}

function requireConnection(ctx: ActionContext): string | null {
  return ctx.connectionId ?? null;
}

async function loadEncounterChart(clinicId: string, encounterId: string) {
  const { data, error } = await supabaseAdmin
    .from('hub_encounters')
    .select(
      'id, pet_id, unit_id, status, chief_complaint, summary_notes, anamnesis, physical_exam, diagnosis, clinical_revision',
    )
    .eq('id', encounterId)
    .eq('clinic_id', clinicId)
    .is('deleted_at', null)
    .maybeSingle();
  if (error || !data) return null;
  return data as Record<string, unknown>;
}

async function openContextForPet(
  ctx: ActionContext,
  input: { pet_name?: string; pet_id?: string; encounter_id?: string },
): Promise<ActionResult> {
  if (!isPetmiMcpClinicalEnabled()) return clinicalOff();
  const connectionId = requireConnection(ctx);
  if (!connectionId) {
    return { status: 'forbidden', message: 'Contexto clínico exige conexão OAuth.' };
  }

  let encounterId = input.encounter_id;
  let petId = input.pet_id ?? null;
  let petName = input.pet_name ?? null;

  if (!encounterId) {
    if (!input.pet_name) {
      return { status: 'validation_error', message: 'Informe o nome do pet ou o atendimento.' };
    }
    const found = await findOpenEncounterByPetName({
      clinicId: ctx.clinicId,
      unitId: ctx.unitId,
      petName: input.pet_name,
    });
    if (found.kind === 'error') return { status: 'temporarily_unavailable', message: found.message };
    if (found.kind === 'none') {
      return {
        status: 'not_found',
        message: `Não encontrei atendimento clínico aberto para ${input.pet_name} nesta unidade.`,
        petName: input.pet_name,
      };
    }
    if (found.kind === 'homonyms') {
      return {
        status: 'needs_disambiguation',
        message: 'Há mais de um pet com esse nome em atendimento. Esclareça qual.',
        data: { candidates: found.pets },
        petName: input.pet_name,
      };
    }
    encounterId = found.encounterId;
    petId = found.petId;
    petName = found.petName;
  }

  const chart = await loadEncounterChart(ctx.clinicId, encounterId);
  if (!chart) return { status: 'not_found', message: 'Atendimento não encontrado.' };
  if (chart.unit_id !== ctx.unitId) {
    return { status: 'forbidden', message: 'Atendimento de outra unidade ou sem unidade.' };
  }
  if (chart.status !== 'waiting' && chart.status !== 'in_progress') {
    return { status: 'invalid_state', message: 'Só atendimento aberto aceita rascunho.' };
  }

  const created = await createClinicalContext({
    connectionId,
    userId: ctx.userId,
    clinicId: ctx.clinicId,
    unitId: ctx.unitId,
    encounterId,
    petId: (chart.pet_id as string | null) ?? petId,
    clinicalRevision: Number(chart.clinical_revision ?? 0),
  });

  return {
    status: 'executed',
    message: `${petName || 'Paciente'}: contexto clínico aberto. O prontuário só muda depois da confirmação nesta conversa.`,
    encounterId,
    petName: petName ?? undefined,
    data: {
      context_id: created.context.id,
      draft_id: created.draft.id,
      clinical_revision: created.context.clinicalRevision,
      draft_revision: created.draft.draftRevision,
      field_catalog: clinicalFieldCatalogForMcp(),
    },
  };
}

type BoundDraftOk = {
  ok: true;
  bound: Extract<Awaited<ReturnType<typeof getBoundDraft>>, { ok: true }>;
  chart: Record<string, unknown>;
};

async function boundDraft(
  ctx: ActionContext,
  input: { context_id?: string; draft_id?: string },
): Promise<BoundDraftOk | { ok: false; error: ActionResult }> {
  if (!isPetmiMcpClinicalEnabled()) return { ok: false, error: clinicalOff() };
  const connectionId = requireConnection(ctx);
  if (!connectionId) {
    return { ok: false, error: { status: 'forbidden', message: 'Contexto clínico exige conexão OAuth.' } };
  }
  const bound = await getBoundDraft({
    connectionId,
    userId: ctx.userId,
    clinicId: ctx.clinicId,
    unitId: ctx.unitId,
    contextId: input.context_id,
    draftId: input.draft_id,
  });
  if (!bound.ok) return { ok: false, error: { status: 'invalid_state', message: bound.message } };
  if (bound.draft.status === 'saved' || bound.draft.status === 'purged') {
    return {
      ok: false,
      error: { status: 'invalid_state', message: 'Este rascunho já foi salvo. Abra o atendimento de novo.' },
    };
  }
  const chart = await loadEncounterChart(ctx.clinicId, bound.draft.encounterId);
  if (!chart) return { ok: false, error: { status: 'not_found', message: 'Atendimento não encontrado.' } };
  if (chart.status !== 'waiting' && chart.status !== 'in_progress') {
    return {
      ok: false,
      error: { status: 'invalid_state', message: 'O atendimento mudou de status. Identifique o paciente de novo.' },
    };
  }
  await touchDraft(bound.draft, bound.context);
  return { ok: true, bound, chart };
}

export function registerClinicalActions(): void {
  if (registered) return;
  registered = true;

  const legacyUnavailable = async (): Promise<ActionResult> => ({
    status: 'forbidden',
    message: 'Esta ferramenta de anamnese foi desligada. Use o rascunho com context_id.',
  });

  registerAction({
    id: CLINICAL_IDS.prepareLegacy,
    description: 'Desligada. Não use.',
    kind: 'write',
    inputSchema: z.object({ pet_name: z.string().optional() }).passthrough(),
    permissions: ['hub.clinic.write'],
    confirmationPolicy: 'server_challenge',
    readOnlyHint: false,
    mcpHidden: true,
    handler: legacyUnavailable,
  });

  registerAction({
    id: CLINICAL_IDS.confirmLegacy,
    description: 'Desligada. Não use.',
    kind: 'write',
    inputSchema: z.object({ confirmation_id: z.string().optional() }).passthrough(),
    permissions: ['hub.clinic.write'],
    confirmationPolicy: 'server_challenge',
    readOnlyHint: false,
    destructiveHint: true,
    mcpHidden: true,
    handler: legacyUnavailable,
  });

  registerAction({
    id: CLINICAL_IDS.getActive,
    description:
      'Abre um contexto clínico para o pet e devolve context_id. Não guarda último paciente da conexão.',
    kind: 'write',
    inputSchema: z.object({ pet_name: z.string().min(1) }),
    permissions: ['hub.clinic.read'],
    confirmationPolicy: 'none',
    readOnlyHint: false,
    async handler(ctx, input: { pet_name: string }) {
      return openContextForPet(ctx, input);
    },
  });

  registerAction({
    id: CLINICAL_IDS.openContext,
    description:
      'Resolve o atendimento aberto e cria context_id e draft_id. Toda tool seguinte exige esse id.',
    kind: 'write',
    inputSchema: z.object({
      pet_name: z.string().min(1).optional(),
      pet_id: z.string().uuid().optional(),
      encounter_id: z.string().uuid().optional(),
    }),
    permissions: ['hub.clinic.read'],
    confirmationPolicy: 'none',
    readOnlyHint: false,
    async handler(ctx, input: { pet_name?: string; pet_id?: string; encounter_id?: string }) {
      return openContextForPet(ctx, input);
    },
  });

  registerAction({
    id: CLINICAL_IDS.listDrafts,
    description: 'Lista rascunhos clínicos ainda válidos desta conexão, usuário, clínica e unidade.',
    kind: 'read',
    inputSchema: z.object({}),
    permissions: ['hub.clinic.read'],
    confirmationPolicy: 'none',
    readOnlyHint: true,
    async handler(ctx) {
      if (!isPetmiMcpClinicalEnabled()) return clinicalOff();
      const connectionId = requireConnection(ctx);
      if (!connectionId) return { status: 'forbidden', message: 'Contexto clínico exige conexão OAuth.' };
      const drafts = await listOpenDrafts({
        connectionId,
        userId: ctx.userId,
        clinicId: ctx.clinicId,
        unitId: ctx.unitId,
      });
      return {
        status: 'executed',
        message: drafts.length ? `${drafts.length} rascunho(s) em aberto.` : 'Nenhum rascunho em aberto.',
        data: {
          drafts: drafts.map((d) => ({
            draft_id: d.id,
            context_id: d.contextId,
            encounter_id: d.encounterId,
            draft_revision: d.draftRevision,
            expires_at: d.expiresAt,
          })),
        },
      };
    },
  });

  registerAction({
    id: CLINICAL_IDS.getDraft,
    description: 'Mostra o prontuário atual, o rascunho e a revisão. Exige context_id ou draft_id.',
    kind: 'read',
    inputSchema: boundIdSchema,
    permissions: ['hub.clinic.read'],
    confirmationPolicy: 'none',
    readOnlyHint: true,
    async handler(ctx, input: { context_id?: string; draft_id?: string }) {
      const loaded = await boundDraft(ctx, input);
      if (!loaded.ok) return loaded.error;
      const document = documentFromEncounter(loaded.chart);
      const preview = applyClinicalOperations(document, loaded.bound.draft.operations, { source: 'chatgpt' });
      const data: Record<string, unknown> = {
        context_id: loaded.bound.context.id,
        draft_id: loaded.bound.draft.id,
        encounter_id: loaded.bound.draft.encounterId,
        clinical_revision: Number(loaded.chart.clinical_revision ?? 0),
        draft_revision: loaded.bound.draft.draftRevision,
        chart: document,
        draft_operations: loaded.bound.draft.operations,
        preview: preview.ok ? preview.document : document,
        field_catalog: clinicalFieldCatalogForMcp(),
      };
      if (isPetmiMcpUiEnabled()) {
        data.ui = {
          encounter_id: loaded.bound.draft.encounterId,
          hub_path: `/hub/clinica/atendimentos/${loaded.bound.draft.encounterId}`,
          preview: preview.ok ? preview.document : document,
        };
      }
      return {
        status: 'executed',
        message: 'Prontuário atual e rascunho.',
        encounterId: loaded.bound.draft.encounterId,
        data,
      };
    },
  });

  registerAction({
    id: CLINICAL_IDS.patchDraft,
    description:
      'Aplica operações no rascunho do servidor. Não grava o prontuário. Use somente os paths de field_catalog. Texto: append complementa, replace corrige. Chips diet_types e behavior_today: add marca e remove desmarca; um rótulo como “Sociável / tranquilo” vira a chave sociavel. Chip único usa a chave canônica: dor leve é mild, TPC < 2 s é lt2. Não invente campo. Campos omitidos não são apagados. Hipóteses e conclusões só com texto ditado pelo veterinário. Sem CID.',
    kind: 'write',
    inputSchema: boundIdSchema.extend({
      draft_revision: z.number().int().nonnegative(),
      operations: z.array(clinicalOpSchema).min(1),
    }),
    permissions: ['hub.clinic.write'],
    confirmationPolicy: 'none',
    readOnlyHint: false,
    async handler(
      ctx,
      input: {
        context_id?: string;
        draft_id?: string;
        draft_revision: number;
        operations: ClinicalOperation[];
      },
    ) {
      const loaded = await boundDraft(ctx, input);
      if (!loaded.ok) return loaded.error;
      const incoming = normalizeChatgptOperations(input.operations);
      if (!incoming.ok) return { status: 'validation_error', message: incoming.message };
      const combined = normalizeChatgptOperations([...loaded.bound.draft.operations, ...incoming.operations]);
      if (!combined.ok) return { status: 'validation_error', message: combined.message };
      const nextOps = combined.operations;
      const preview = applyClinicalOperations(documentFromEncounter(loaded.chart), nextOps, {
        source: 'chatgpt',
      });
      if (!preview.ok) return { status: 'validation_error', message: preview.message };
      const saved = await saveDraftOperations({
        draft: loaded.bound.draft,
        context: loaded.bound.context,
        operations: nextOps,
        expectedDraftRevision: input.draft_revision,
      });
      if (!saved.ok) return { status: 'resource_conflict', message: saved.message };
      await invalidateDraftChallenges(saved.draft.id);
      const destructive = input.operations.some((op) => op.op === 'replace' || op.op === 'clear');
      return {
        status: 'executed',
        message: 'Rascunho atualizado. O atendimento aberto ainda não mudou. Prepare o salvamento e peça confirmação ao profissional.',
        encounterId: saved.draft.encounterId,
        data: {
          draft_id: saved.draft.id,
          context_id: loaded.bound.context.id,
          draft_revision: saved.draft.draftRevision,
          preview: preview.document,
          destructive,
        },
      };
    },
  });

  registerAction({
    id: CLINICAL_IDS.prepareSave,
    description:
      'Congela o rascunho com hash, validade e uso único. Não grava o prontuário. Mostre o resumo ao profissional e peça confirmação nesta conversa. Não envie link, login nem JSON.',
    kind: 'write',
    inputSchema: boundIdSchema,
    permissions: ['hub.clinic.write'],
    confirmationPolicy: 'server_challenge',
    readOnlyHint: false,
    async handler(ctx, input: { context_id?: string; draft_id?: string }) {
      const loaded = await boundDraft(ctx, input);
      if (!loaded.ok) return loaded.error;
      if (!loaded.bound.draft.operations.length) {
        return { status: 'invalid_state', message: 'O rascunho está vazio.' };
      }
      const before = documentFromEncounter(loaded.chart);
      const preview = applyClinicalOperations(before, loaded.bound.draft.operations, { source: 'chatgpt' });
      if (!preview.ok) return { status: 'validation_error', message: preview.message };
      const frozen = {
        draft_id: loaded.bound.draft.id,
        encounter_id: loaded.bound.draft.encounterId,
        clinical_revision: Number(loaded.chart.clinical_revision ?? 0),
        draft_revision: loaded.bound.draft.draftRevision,
        operations: loaded.bound.draft.operations,
      };
      const diff = diffClinicalDocuments(before, preview.document);
      const readable = buildClinicalSavePreview({ operations: loaded.bound.draft.operations, diff });
      const hubApproval = isPetmiMcpClinicalHubApprovalRequired();
      const confirmation = await createConfirmation({
        userId: ctx.userId,
        clinicId: ctx.clinicId,
        unitId: ctx.unitId,
        actionId: CLINICAL_IDS.confirmSave,
        payload: frozen,
        entityIds: {
          encounter_id: loaded.bound.draft.encounterId,
          draft_id: loaded.bound.draft.id,
        },
        connectionId: ctx.connectionId,
        requiresHumanApproval: hubApproval,
        draftId: loaded.bound.draft.id,
        expectedRevision: Number(loaded.chart.clinical_revision ?? 0),
        frozenPatch: { operations: loaded.bound.draft.operations, diff },
        ttlMs: 5 * 60 * 1000,
      });
      if (hubApproval) {
        return {
          status: 'needs_confirmation',
          message: `Revise e aprove no PetMi: ${confirmationApprovalUrl(confirmation.id)}\n${readable.text}`,
          encounterId: loaded.bound.draft.encounterId,
          confirmationId: confirmation.id,
          data: {
            confirmation_id: confirmation.id,
            approval_url: confirmationApprovalUrl(confirmation.id),
            preview: readable.text,
            payload_hash: confirmation.payloadHash,
            expires_at: confirmation.expiresAt,
          },
        };
      }
      return {
        status: 'needs_confirmation',
        message: `${readable.text}\nPeça ao profissional para confirmar nesta conversa. Só então chame clinical.confirm_save com confirmation_id e draft_id. Uma chamada de ferramenta sozinha não prova a aprovação.`,
        encounterId: loaded.bound.draft.encounterId,
        confirmationId: confirmation.id,
        data: {
          confirmation_id: confirmation.id,
          draft_id: loaded.bound.draft.id,
          preview: readable.text,
          payload_hash: confirmation.payloadHash,
          expires_at: confirmation.expiresAt,
        },
      };
    },
  });

  registerAction({
    id: CLINICAL_IDS.confirmSave,
    description:
      'Grava no atendimento aberto somente o payload congelado. Chame depois que o profissional confirmar nesta conversa. Envie só confirmation_id e draft_id. Não reenvie o conteúdo clínico.',
    kind: 'write',
    inputSchema: z.object({
      confirmation_id: z.string().uuid(),
      draft_id: z.string().uuid(),
    }),
    permissions: ['hub.clinic.write'],
    confirmationPolicy: 'server_challenge',
    readOnlyHint: false,
    destructiveHint: true,
    async handler(ctx, input: { confirmation_id: string; draft_id: string }) {
      if (!isPetmiMcpClinicalEnabled()) return clinicalOff();
      const pending = await getConfirmation(input.confirmation_id);
      if (!pending) return { status: 'invalid_state', message: 'Confirmação não encontrada.' };
      if (pending.draftId && pending.draftId !== input.draft_id) {
        return { status: 'invalid_state', message: 'A confirmação não pertence a este rascunho.' };
      }
      if (pending.connectionId && ctx.connectionId && pending.connectionId !== ctx.connectionId) {
        return { status: 'forbidden', message: 'A confirmação pertence a outra conexão.' };
      }
      if (pending.requiresHumanApproval && !pending.humanApprovedAt) {
        return {
          status: 'needs_confirmation',
          message: `Ainda falta a aprovação no PetMi: ${confirmationApprovalUrl(pending.id)}`,
          confirmationId: pending.id,
          data: { approval_url: confirmationApprovalUrl(pending.id) },
        };
      }

      const loaded = await boundDraft(ctx, { draft_id: input.draft_id });
      if (!loaded.ok) return loaded.error;
      const frozen = pending.payload;
      if (
        Number(frozen.draft_revision) !== loaded.bound.draft.draftRevision ||
        Number(frozen.clinical_revision) !== Number(loaded.chart.clinical_revision ?? 0)
      ) {
        return {
          status: 'resource_conflict',
          message: 'O rascunho ou o prontuário mudou. O rascunho foi preservado. Prepare o salvamento de novo.',
          data: { draft_id: loaded.bound.draft.id },
        };
      }

      const consumed = await consumeConfirmation({
        confirmationId: input.confirmation_id,
        userId: ctx.userId,
        clinicId: ctx.clinicId,
        unitId: ctx.unitId,
        actionId: CLINICAL_IDS.confirmSave,
        payload: pending.payload,
        connectionId: ctx.connectionId,
      });
      if (!consumed.ok) {
        const messages = {
          not_found: 'Confirmação não encontrada.',
          expired: 'Confirmação expirada. Prepare o salvamento novamente.',
          mismatch: 'A confirmação não confere com este rascunho.',
          consumed: 'Esta confirmação já foi utilizada.',
          not_approved: 'Ainda falta a aprovação no PetMi.',
        } as const;
        return {
          status: consumed.reason === 'not_approved' ? 'needs_confirmation' : 'invalid_state',
          message: messages[consumed.reason],
        };
      }

      const operations = (frozen.operations as ClinicalOperation[]) ?? [];
      const written = await writeClinicalEncounter({
        encounterId: loaded.bound.draft.encounterId,
        clinicId: ctx.clinicId,
        expectedRevision: Number(frozen.clinical_revision ?? 0),
        actorUserId: ctx.userId,
        source: 'chatgpt',
        operations,
        requiredUnitId: ctx.unitId,
      });
      if (!written.ok) {
        await releaseConfirmation(input.confirmation_id);
        return {
          status: written.status === 409 ? 'resource_conflict' : written.status === 404 ? 'not_found' : 'invalid_state',
          message: written.message,
          encounterId: loaded.bound.draft.encounterId,
          data: {
            draft_id: loaded.bound.draft.id,
            current_revision: written.currentRevision,
            current: written.current,
          },
        };
      }
      await markDraftSaved(loaded.bound.draft.id);
      return {
        status: 'executed',
        message: 'Atendimento aberto atualizado.',
        encounterId: loaded.bound.draft.encounterId,
        data: { clinical_revision: written.clinicalRevision, changed_paths: written.changedPaths },
      };
    },
  });

  registerAction({
    id: CLINICAL_IDS.cancelSave,
    description:
      'Cancela a confirmação pendente sem gravar o atendimento. Use quando o profissional recusar o salvamento.',
    kind: 'write',
    inputSchema: z.object({
      confirmation_id: z.string().uuid(),
      draft_id: z.string().uuid(),
    }),
    permissions: ['hub.clinic.write'],
    confirmationPolicy: 'none',
    readOnlyHint: false,
    async handler(ctx, input: { confirmation_id: string; draft_id: string }) {
      if (!isPetmiMcpClinicalEnabled()) return clinicalOff();
      const pending = await getConfirmation(input.confirmation_id);
      if (!pending) return { status: 'invalid_state', message: 'Confirmação não encontrada.' };
      if (pending.draftId && pending.draftId !== input.draft_id) {
        return { status: 'invalid_state', message: 'A confirmação não pertence a este rascunho.' };
      }
      if (pending.userId !== ctx.userId || pending.clinicId !== ctx.clinicId || pending.unitId !== ctx.unitId) {
        return { status: 'forbidden', message: 'A confirmação não pertence a esta conta.' };
      }
      if (pending.connectionId && ctx.connectionId && pending.connectionId !== ctx.connectionId) {
        return { status: 'forbidden', message: 'A confirmação pertence a outra conexão.' };
      }
      if (pending.status === 'consumed') {
        return { status: 'invalid_state', message: 'Esta confirmação já foi utilizada.' };
      }
      await expireConfirmation(pending.id);
      return {
        status: 'executed',
        message: 'Confirmação cancelada. Nada foi gravado no atendimento.',
        encounterId: pending.entityIds.encounter_id ?? undefined,
        data: { confirmation_id: pending.id, draft_id: input.draft_id },
      };
    },
  });

  registerAction({
    id: CLINICAL_IDS.listPrevious,
    description: 'Lista atendimentos anteriores do pet do contexto. Somente leitura.',
    kind: 'read',
    inputSchema: boundIdSchema,
    permissions: ['hub.clinic.read'],
    confirmationPolicy: 'none',
    readOnlyHint: true,
    async handler(ctx, input: { context_id?: string; draft_id?: string }) {
      const loaded = await boundDraft(ctx, input);
      if (!loaded.ok) return loaded.error;
      const petId = loaded.bound.draft.petId;
      if (!petId) return { status: 'not_found', message: 'Este atendimento ainda não tem pet identificado.' };
      const { data, error } = await supabaseAdmin
        .from('hub_encounters')
        .select('id, status, started_at, completed_at, chief_complaint, summary_notes')
        .eq('clinic_id', ctx.clinicId)
        .eq('pet_id', petId)
        .eq('unit_id', ctx.unitId)
        .is('deleted_at', null)
        .order('started_at', { ascending: false })
        .limit(20);
      if (error) return { status: 'temporarily_unavailable', message: error.message };
      return {
        status: 'executed',
        message: 'Atendimentos anteriores.',
        data: { encounters: data ?? [] },
      };
    },
  });

  registerAction({
    id: CLINICAL_IDS.weightHistory,
    description: 'Lista pesos registrados em physical_exam.weight_kg dos atendimentos do pet.',
    kind: 'read',
    inputSchema: boundIdSchema,
    permissions: ['hub.clinic.read'],
    confirmationPolicy: 'none',
    readOnlyHint: true,
    async handler(ctx, input: { context_id?: string; draft_id?: string }) {
      const loaded = await boundDraft(ctx, input);
      if (!loaded.ok) return loaded.error;
      const petId = loaded.bound.draft.petId;
      if (!petId) return { status: 'not_found', message: 'Este atendimento ainda não tem pet identificado.' };
      const { data, error } = await supabaseAdmin
        .from('hub_encounters')
        .select('id, started_at, physical_exam')
        .eq('clinic_id', ctx.clinicId)
        .eq('pet_id', petId)
        .eq('unit_id', ctx.unitId)
        .is('deleted_at', null)
        .order('started_at', { ascending: false })
        .limit(30);
      if (error) return { status: 'temporarily_unavailable', message: error.message };
      const weights = (data ?? [])
        .map((row) => {
          const exam = (row as { physical_exam?: { weight_kg?: unknown } }).physical_exam;
          return {
            encounter_id: (row as { id: string }).id,
            started_at: (row as { started_at: string | null }).started_at,
            weight_kg: exam?.weight_kg ?? null,
          };
        })
        .filter((row) => row.weight_kg != null && row.weight_kg !== '');
      return { status: 'executed', message: 'Histórico de peso.', data: { weights } };
    },
  });

  registerAction({
    id: CLINICAL_IDS.listExams,
    description: 'Lista exames já existentes do pet do contexto. Não solicita exame novo.',
    kind: 'read',
    inputSchema: boundIdSchema,
    permissions: ['hub.clinic.read'],
    confirmationPolicy: 'none',
    readOnlyHint: true,
    async handler(ctx, input: { context_id?: string; draft_id?: string }) {
      const loaded = await boundDraft(ctx, input);
      if (!loaded.ok) return loaded.error;
      const petId = loaded.bound.draft.petId;
      if (!petId) return { status: 'not_found', message: 'Este atendimento ainda não tem pet identificado.' };
      const { data, error } = await supabaseAdmin
        .from('hub_clinical_exams')
        .select('id, status, exam_type, requested_at, result_text, hub_encounter_id')
        .eq('clinic_id', ctx.clinicId)
        .eq('pet_id', petId)
        .is('deleted_at', null)
        .order('requested_at', { ascending: false })
        .limit(30);
      if (error) return { status: 'temporarily_unavailable', message: error.message };
      return { status: 'executed', message: 'Exames existentes.', data: { exams: data ?? [] } };
    },
  });

  registerAction({
    id: CLINICAL_IDS.listPrescriptions,
    description: 'Lista prescrições já existentes do pet. Não emite receita.',
    kind: 'read',
    inputSchema: boundIdSchema,
    permissions: ['hub.clinic.read'],
    confirmationPolicy: 'none',
    readOnlyHint: true,
    async handler(ctx, input: { context_id?: string; draft_id?: string }) {
      const loaded = await boundDraft(ctx, input);
      if (!loaded.ok) return loaded.error;
      const petId = loaded.bound.draft.petId;
      if (!petId) return { status: 'not_found', message: 'Este atendimento ainda não tem pet identificado.' };
      const { data, error } = await supabaseAdmin
        .from('hub_prescriptions')
        .select('id, status, prescribed_at, hub_encounter_id')
        .eq('clinic_id', ctx.clinicId)
        .eq('pet_id', petId)
        .is('deleted_at', null)
        .order('prescribed_at', { ascending: false })
        .limit(20);
      if (error) return { status: 'temporarily_unavailable', message: error.message };
      return { status: 'executed', message: 'Prescrições existentes.', data: { prescriptions: data ?? [] } };
    },
  });

  registerAction({
    id: CLINICAL_IDS.listActiveEncounters,
    description:
      'Lista os atendimentos clínicos abertos nesta unidade, sem precisar do nome do pet: nome do pet e do tutor, horário de início, veterinário responsável e status (Aguardando ou Em atendimento). Somente leitura. Não abre contexto e não altera o atendimento. Use status in_progress para listar só quem está em atendimento, waiting para quem está aguardando, ou omita para os dois. Para trabalhar em um atendimento, chame open_context com o nome do pet.',
    kind: 'read',
    inputSchema: z.object({
      status: z
        .string()
        .optional()
        .describe('waiting ou Aguardando; in_progress ou Em atendimento; all para todos os abertos.'),
    }),
    permissions: ['hub.clinic.read'],
    confirmationPolicy: 'none',
    readOnlyHint: true,
    async handler(ctx, input: { status?: string }) {
      if (!isPetmiMcpClinicalEnabled()) return clinicalOff();
      return listActiveClinicalEncounters(ctx, input);
    },
  });

  registerAction({
    id: CLINICAL_IDS.listHospitalizations,
    description:
      'Lista os pets já internados nesta unidade: nome, leito, motivo e desde quando. Somente leitura. Não interna, não dá alta e não abre ficha de quem ainda não está internado. Se informar pet_name, filtra esse pet e pede desambiguação se houver homônimo.',
    kind: 'read',
    inputSchema: z.object({ pet_name: z.string().min(1).optional() }),
    permissions: ['hub.clinic.read'],
    confirmationPolicy: 'none',
    readOnlyHint: true,
    async handler(ctx, input: { pet_name?: string }) {
      if (!isPetmiMcpClinicalEnabled()) return clinicalOff();
      return listActiveHospitalizationCensus(ctx, input.pet_name);
    },
  });

  registerAction({
    id: CLINICAL_IDS.getHospitalization,
    description:
      'Mostra a ficha de um pet já internado nesta unidade: leito, motivo, últimos eventos, plano de medicação vigente e doses de hoje, inclusive as atrasadas. Somente leitura. Não interna, não dá alta, não registra evento e não administra dose. Informe pet_name. Se houver homônimo, use hospitalization_id devolvido pelo censo.',
    kind: 'read',
    inputSchema: z.object({
      pet_name: z.string().min(1).optional(),
      hospitalization_id: z.string().uuid().optional(),
    }),
    permissions: ['hub.clinic.read'],
    confirmationPolicy: 'none',
    readOnlyHint: true,
    async handler(ctx, input: { pet_name?: string; hospitalization_id?: string }) {
      if (!isPetmiMcpClinicalEnabled()) return clinicalOff();
      const chart = await loadHospitalizationChart(ctx, input);
      if (chart.status !== 'executed' || !chart.data) return chart;
      return { ...chart, data: { ...chart.data, record_catalog: hospitalizationWriteCatalog() } };
    },
  });

  registerAction({
    id: CLINICAL_IDS.recordHospitalizationEvent,
    description:
      'Prepara um registro na ficha de pet já internado: vitais, alimentação, fluido, enfermagem, nota ou medicação avulsa. Não grava na primeira chamada. Use as chaves do Hub. Medicação do plano não entra aqui: use complete_hospitalization_dose. Mostre o resumo e peça confirmação nesta conversa. Só chame de novo com os mesmos dados e confirmation_id depois da confirmação. Não interna, não dá alta e não lança cobrança.',
    kind: 'write',
    inputSchema: z.object({
      pet_name: z.string().min(1).optional(),
      hospitalization_id: z.string().uuid().optional(),
      kind: z.enum(HOSPITALIZATION_EVENT_KINDS),
      payload: z.record(z.string(), z.unknown()),
      confirmation_id: z.string().uuid().optional(),
    }),
    permissions: ['hub.clinic.write'],
    confirmationPolicy: 'server_challenge',
    readOnlyHint: false,
    destructiveHint: true,
    async handler(
      ctx,
      input: {
        pet_name?: string;
        hospitalization_id?: string;
        kind: (typeof HOSPITALIZATION_EVENT_KINDS)[number];
        payload: Record<string, unknown>;
        confirmation_id?: string;
      },
    ) {
      if (!isPetmiMcpClinicalEnabled()) return clinicalOff();
      const preview = await previewHospitalizationEvent(ctx, input);
      if (!preview.ok) return preview.result;
      return confirmHospitalizationWrite(ctx, {
        actionId: CLINICAL_IDS.recordHospitalizationEvent,
        confirmationId: input.confirmation_id,
        preview: preview.preview,
        petName: preview.petName,
        payload: {
          pet_name: preview.petName,
          hospitalization_id: preview.hospitalizationId,
          kind: preview.kind,
          event_payload: preview.payload,
        },
        entityIds: { hospitalization_id: preview.hospitalizationId },
        samePayload: (pending) =>
          String(pending.hospitalization_id || '') === preview.hospitalizationId &&
          String(pending.kind || '') === preview.kind &&
          stableHospitalizationPayload(pending.event_payload ?? {}) === stableHospitalizationPayload(preview.payload),
        changedMessage: 'O registro mudou depois da preparação. Peça a confirmação de novo.',
        apply: (frozen) =>
          applyHospitalizationEvent(ctx, {
            hospitalizationId: String(frozen.hospitalization_id || preview.hospitalizationId),
            petName: preview.petName,
            kind: (frozen.kind as typeof preview.kind) || preview.kind,
            payload: (frozen.event_payload as Record<string, unknown>) || preview.payload,
          }),
      });
    },
  });

  registerAction({
    id: CLINICAL_IDS.completeHospitalizationDose,
    description:
      'Prepara a administração de uma dose que já existe no plano de hoje. Não grava na primeira chamada. outcome: administered ou not_administered. Não administrada exige reason_code. Mostre o resumo e peça confirmação nesta conversa. Só chame de novo com os mesmos dados e confirmation_id. Não cria ordem nova e não usa medicação avulsa.',
    kind: 'write',
    inputSchema: z.object({
      pet_name: z.string().min(1).optional(),
      hospitalization_id: z.string().uuid().optional(),
      dose_id: z.string().uuid().optional(),
      medication_name: z.string().min(1).optional(),
      time: z.string().min(1).optional(),
      outcome: z.enum(['administered', 'not_administered']),
      reason_code: z.string().min(1).optional(),
      notes: z.string().min(1).optional(),
      confirmation_id: z.string().uuid().optional(),
    }),
    permissions: ['hub.clinic.read'],
    confirmationPolicy: 'server_challenge',
    readOnlyHint: false,
    destructiveHint: true,
    async handler(
      ctx,
      input: {
        pet_name?: string;
        hospitalization_id?: string;
        dose_id?: string;
        medication_name?: string;
        time?: string;
        outcome: 'administered' | 'not_administered';
        reason_code?: string;
        notes?: string;
        confirmation_id?: string;
      },
    ) {
      if (!isPetmiMcpClinicalEnabled()) return clinicalOff();
      const preview = await previewHospitalizationDose(ctx, input);
      if (!preview.ok) return preview.result;
      return confirmHospitalizationWrite(ctx, {
        actionId: CLINICAL_IDS.completeHospitalizationDose,
        confirmationId: input.confirmation_id,
        preview: preview.preview,
        petName: preview.petName,
        payload: {
          pet_name: preview.petName,
          hospitalization_id: preview.hospitalizationId,
          dose_id: preview.doseId,
          outcome: preview.outcome,
          reason_code: preview.reasonCode,
          notes: preview.notes,
        },
        entityIds: { hospitalization_id: preview.hospitalizationId },
        samePayload: (pending) =>
          String(pending.dose_id || '') === preview.doseId &&
          String(pending.outcome || '') === preview.outcome &&
          String(pending.reason_code || '') === String(preview.reasonCode || '') &&
          String(pending.notes || '') === String(preview.notes || ''),
        changedMessage: 'A dose mudou depois da preparação. Peça a confirmação de novo.',
        apply: (frozen) =>
          applyHospitalizationDose(ctx, {
            hospitalizationId: String(frozen.hospitalization_id || preview.hospitalizationId),
            petName: preview.petName,
            doseId: String(frozen.dose_id || preview.doseId),
            outcome: (frozen.outcome as typeof preview.outcome) || preview.outcome,
            reasonCode: frozen.reason_code == null ? preview.reasonCode : String(frozen.reason_code),
            notes: frozen.notes == null ? preview.notes : String(frozen.notes),
            confirmationId: input.confirmation_id || preview.doseId,
          }),
      });
    },
  });

  const cancelHospitalizationWrite = (
    actionId: string,
    targetActionId: string,
    message: string,
    cancelledMessage = 'Confirmação cancelada. Nada foi gravado na ficha.',
    permission = 'hub.clinic.read',
  ) => {
    registerAction({
      id: actionId,
      description: message,
      kind: 'write',
      inputSchema: z.object({ confirmation_id: z.string().uuid() }),
      permissions: [permission],
      confirmationPolicy: 'none',
      readOnlyHint: false,
      async handler(ctx, input: { confirmation_id: string }) {
        if (!isPetmiMcpClinicalEnabled()) return clinicalOff();
        const pending = await getConfirmation(input.confirmation_id);
        if (!pending || pending.actionId !== targetActionId) {
          return { status: 'invalid_state', message: 'Confirmação não encontrada.' };
        }
        if (pending.userId !== ctx.userId || pending.clinicId !== ctx.clinicId || pending.unitId !== ctx.unitId) {
          return { status: 'forbidden', message: 'A confirmação não pertence a esta conta.' };
        }
        if (pending.connectionId && ctx.connectionId && pending.connectionId !== ctx.connectionId) {
          return { status: 'forbidden', message: 'A confirmação pertence a outra conexão.' };
        }
        if (pending.status === 'consumed') {
          return { status: 'invalid_state', message: 'Esta confirmação já foi utilizada.' };
        }
        await expireConfirmation(input.confirmation_id);
        return {
          status: 'executed',
          message: cancelledMessage,
          data: { confirmation_id: pending.id },
        };
      },
    });
  };

  cancelHospitalizationWrite(
    CLINICAL_IDS.cancelHospitalizationEvent,
    CLINICAL_IDS.recordHospitalizationEvent,
    'Cancela a confirmação pendente de registro na ficha de internação, sem gravar.',
  );
  cancelHospitalizationWrite(
    CLINICAL_IDS.cancelHospitalizationDose,
    CLINICAL_IDS.completeHospitalizationDose,
    'Cancela a confirmação pendente de administração de dose, sem gravar.',
  );

  registerAction({
    id: CLINICAL_IDS.listSolicitations,
    description:
      'Lista a receita, as solicitações de exame e os encaminhamentos do atendimento aberto. Somente leitura. Informe context_id, draft_id, encounter_id ou pet_name. Indica se o documento já foi emitido.',
    kind: 'read',
    inputSchema: solicitationTargetSchema,
    permissions: ['hub.clinic.read'],
    confirmationPolicy: 'none',
    readOnlyHint: true,
    async handler(ctx, input: SolicitationTargetInput) {
      if (!isPetmiMcpClinicalEnabled()) return clinicalOff();
      return listEncounterSolicitations(ctx, input);
    },
  });

  registerAction({
    id: CLINICAL_IDS.addPrescriptionItems,
    description:
      'Prepara a inclusão de medicamentos na receita do atendimento aberto, como itens pendentes. Não grava na primeira chamada. Não emite PDF nem link validável e não envia ao tutor. Não altera receita já emitida. Informe a posologia quando o veterinário a tiver dito. Mostre o resumo com medicamento, dose, via, posologia e duração, e peça confirmação nesta conversa. Só chame de novo com os mesmos dados e confirmation_id depois da confirmação. Recusa: cancel_prescription_items.',
    kind: 'write',
    inputSchema: solicitationTargetSchema.extend({
      items: z.array(prescriptionItemSchema).min(1).max(20),
      confirmation_id: z.string().uuid().optional(),
    }),
    permissions: ['hub.clinic.write'],
    confirmationPolicy: 'server_challenge',
    readOnlyHint: false,
    destructiveHint: true,
    async handler(
      ctx,
      input: SolicitationTargetInput & { items: PrescriptionItemInput[]; confirmation_id?: string },
    ) {
      if (!isPetmiMcpClinicalEnabled()) return clinicalOff();
      const preview = await previewPrescriptionItems(ctx, input);
      if (!preview.ok) return preview.result;
      return confirmHospitalizationWrite(ctx, {
        actionId: CLINICAL_IDS.addPrescriptionItems,
        confirmationId: input.confirmation_id,
        preview: preview.preview,
        petName: preview.target.petName,
        payload: {
          pet_name: preview.target.petName,
          encounter_id: preview.target.encounterId,
          items: preview.items,
          prescription_id: preview.prescriptionId,
          prescription_state: preview.prescriptionState,
          preview: preview.preview,
        },
        entityIds: { encounter_id: preview.target.encounterId },
        samePayload: (pending) =>
          String(pending.encounter_id || '') === preview.target.encounterId && sameStable(pending.items, preview.items),
        changedMessage: 'Os itens da receita mudaram depois da preparação. Peça a confirmação de novo.',
        apply: (frozen) =>
          applyPrescriptionItems(ctx, {
            encounterId: String(frozen.encounter_id || preview.target.encounterId),
            petName: String(frozen.pet_name || preview.target.petName),
            items: (frozen.items as PrescriptionItemInput[]) || preview.items,
            prescriptionId: (frozen.prescription_id as string | null) ?? null,
            prescriptionState: String(frozen.prescription_state ?? ''),
          }),
      });
    },
  });

  registerAction({
    id: CLINICAL_IDS.addExamRequests,
    description:
      'Prepara solicitações de exame no atendimento aberto. Não grava na primeira chamada. lab_kind external significa guia de solicitação para laboratório externo; internal é o padrão do Hub. A solicitação não gera cobrança. Não emite PDF nem link validável. Mostre o resumo com o exame e se o laboratório é interno ou externo, e peça confirmação nesta conversa. Só chame de novo com os mesmos dados e confirmation_id depois da confirmação. Recusa: cancel_exam_requests.',
    kind: 'write',
    inputSchema: solicitationTargetSchema.extend({
      exams: z.array(examRequestSchema).min(1).max(20),
      confirmation_id: z.string().uuid().optional(),
    }),
    permissions: ['hub.clinic.write'],
    confirmationPolicy: 'server_challenge',
    readOnlyHint: false,
    destructiveHint: true,
    async handler(ctx, input: SolicitationTargetInput & { exams: ExamRequestInput[]; confirmation_id?: string }) {
      if (!isPetmiMcpClinicalEnabled()) return clinicalOff();
      const preview = await previewExamRequests(ctx, input);
      if (!preview.ok) return preview.result;
      return confirmHospitalizationWrite(ctx, {
        actionId: CLINICAL_IDS.addExamRequests,
        confirmationId: input.confirmation_id,
        preview: preview.preview,
        petName: preview.target.petName,
        payload: {
          pet_name: preview.target.petName,
          encounter_id: preview.target.encounterId,
          exams: preview.exams,
          exam_state: preview.examState,
          preview: preview.preview,
        },
        entityIds: { encounter_id: preview.target.encounterId },
        samePayload: (pending) =>
          String(pending.encounter_id || '') === preview.target.encounterId && sameStable(pending.exams, preview.exams),
        changedMessage: 'As solicitações de exame mudaram depois da preparação. Peça a confirmação de novo.',
        apply: (frozen) =>
          applyExamRequests(ctx, {
            encounterId: String(frozen.encounter_id || preview.target.encounterId),
            petName: String(frozen.pet_name || preview.target.petName),
            exams: (frozen.exams as ExamRequestInput[]) || preview.exams,
            examState: String(frozen.exam_state ?? ''),
          }),
      });
    },
  });

  registerAction({
    id: CLINICAL_IDS.addReferral,
    description:
      'Prepara um encaminhamento para especialista no atendimento aberto. Exige specialty e referral_reason. Não grava na primeira chamada. Não emite PDF nem link validável e não altera encaminhamento emitido. Mostre o resumo com especialidade e motivo, e peça confirmação nesta conversa. Só chame de novo com os mesmos dados e confirmation_id depois da confirmação. Recusa: cancel_referral.',
    kind: 'write',
    inputSchema: solicitationTargetSchema.extend({
      specialty: z.string().trim().min(1).max(200),
      referral_reason: z.string().trim().min(1).max(4000),
      specialist_name: z.string().trim().max(300).optional(),
      specialist_contact: z.string().trim().max(500).optional(),
      clinical_summary: z.string().trim().max(8000).optional(),
      priority: z.enum(['routine', 'urgent']).optional(),
      notes: z.string().trim().max(4000).optional(),
      confirmation_id: z.string().uuid().optional(),
    }),
    permissions: ['hub.clinic.write'],
    confirmationPolicy: 'server_challenge',
    readOnlyHint: false,
    destructiveHint: true,
    async handler(
      ctx,
      input: SolicitationTargetInput & ReferralInput & { confirmation_id?: string },
    ) {
      if (!isPetmiMcpClinicalEnabled()) return clinicalOff();
      const preview = await previewReferral(ctx, input);
      if (!preview.ok) return preview.result;
      return confirmHospitalizationWrite(ctx, {
        actionId: CLINICAL_IDS.addReferral,
        confirmationId: input.confirmation_id,
        preview: preview.preview,
        petName: preview.target.petName,
        payload: {
          pet_name: preview.target.petName,
          encounter_id: preview.target.encounterId,
          referral: preview.referral,
          referral_state: preview.referralState,
          preview: preview.preview,
        },
        entityIds: { encounter_id: preview.target.encounterId },
        samePayload: (pending) =>
          String(pending.encounter_id || '') === preview.target.encounterId &&
          sameStable(pending.referral, preview.referral),
        changedMessage: 'O encaminhamento mudou depois da preparação. Peça a confirmação de novo.',
        apply: (frozen) =>
          applyReferral(ctx, {
            encounterId: String(frozen.encounter_id || preview.target.encounterId),
            petName: String(frozen.pet_name || preview.target.petName),
            referral: (frozen.referral as ReferralInput) || preview.referral,
            referralState: String(frozen.referral_state ?? ''),
          }),
      });
    },
  });

  cancelHospitalizationWrite(
    CLINICAL_IDS.cancelPrescriptionItems,
    CLINICAL_IDS.addPrescriptionItems,
    'Cancela a confirmação pendente de itens da receita, sem gravar.',
    'Confirmação cancelada. Nada foi incluído na receita.',
    'hub.clinic.write',
  );
  cancelHospitalizationWrite(
    CLINICAL_IDS.cancelExamRequests,
    CLINICAL_IDS.addExamRequests,
    'Cancela a confirmação pendente de solicitação de exame, sem gravar.',
    'Confirmação cancelada. Nenhuma solicitação de exame foi incluída.',
    'hub.clinic.write',
  );
  cancelHospitalizationWrite(
    CLINICAL_IDS.cancelReferral,
    CLINICAL_IDS.addReferral,
    'Cancela a confirmação pendente de encaminhamento, sem gravar.',
    'Confirmação cancelada. Nenhum encaminhamento foi incluído.',
    'hub.clinic.write',
  );
}
