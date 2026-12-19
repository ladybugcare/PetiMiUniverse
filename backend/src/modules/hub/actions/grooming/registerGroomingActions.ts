import { z } from 'zod';
import { registerAction } from '../registry';
import { toVoiceScope } from '../context';
import { createConfirmation, consumeConfirmation, getConfirmation } from '../confirmationStore';
import { confirmationApprovalUrl } from '../../../integrations/oauth/confirmUi';
import {
  GROOMING_ACTION_IDS,
  handleFinishBath,
  handleListPending,
  handleMarkReady,
  handleStartService,
} from './groomingDomain';
import type { ActionContext, ActionResult } from '../types';

const petNameSchema = z.object({
  pet_name: z.string().min(1).optional(),
  confirmed: z.boolean().optional(),
  confirmation_id: z.string().uuid().optional(),
});

async function handleMcpMarkReady(
  ctx: ActionContext,
  input: { pet_name: string; confirmation_id?: string },
): Promise<ActionResult> {
  const preview = await handleMarkReady(toVoiceScope(ctx), input.pet_name.trim(), false);
  if (preview.status !== 'needs_confirmation') return preview;

  if (!input.confirmation_id) {
    const payload = {
      pet_name: preview.petName ?? input.pet_name.trim(),
      session_id: preview.sessionId ?? null,
    };
    const confirmation = await createConfirmation({
      userId: ctx.userId,
      clinicId: ctx.clinicId,
      unitId: ctx.unitId,
      actionId: GROOMING_ACTION_IDS.markReady,
      payload,
      entityIds: { session_id: preview.sessionId ?? null },
      connectionId: ctx.connectionId,
      requiresHumanApproval: true,
    });
    return {
      ...preview,
      confirmationId: confirmation.id,
      message: `${preview.message} Aprove no PetMi: ${confirmationApprovalUrl(confirmation.id)}`,
      data: {
        confirmation_id: confirmation.id,
        approval_url: confirmationApprovalUrl(confirmation.id),
      },
    };
  }

  const pending = await getConfirmation(input.confirmation_id);
  if (!pending || pending.actionId !== GROOMING_ACTION_IDS.markReady) {
    return { status: 'invalid_state', message: 'Confirmação não encontrada.' };
  }
  if (!pending.humanApprovedAt) {
    return {
      status: 'needs_confirmation',
      message: `Ainda falta a aprovação no PetMi: ${confirmationApprovalUrl(pending.id)}`,
      confirmationId: pending.id,
      petName: preview.petName,
      sessionId: preview.sessionId,
      data: { approval_url: confirmationApprovalUrl(pending.id) },
    };
  }

  const consumed = await consumeConfirmation({
    confirmationId: input.confirmation_id,
    userId: ctx.userId,
    clinicId: ctx.clinicId,
    unitId: ctx.unitId,
    actionId: GROOMING_ACTION_IDS.markReady,
    payload: pending.payload,
  });
  if (!consumed.ok) {
    return { status: 'invalid_state', message: 'Esta confirmação não pode ser usada.' };
  }
  const approvedPet = String(pending.payload.pet_name || input.pet_name).trim();
  if (approvedPet !== input.pet_name.trim()) {
    return { status: 'invalid_state', message: 'A confirmação é de outro pet. Peça a aprovação de novo.' };
  }
  return handleMarkReady(toVoiceScope(ctx), approvedPet, true);
}

let registered = false;

export function resetGroomingActionsRegistrationForTests(): void {
  registered = false;
}

export function registerGroomingActions(): void {
  if (registered) return;
  registered = true;

  registerAction({
    id: GROOMING_ACTION_IDS.list,
    description:
      'Lista pets aguardando ou em atendimento de banho e tosa hoje na unidade. Use this when the user asks who is waiting for a bath or grooming.',
    kind: 'read',
    inputSchema: z.object({}),
    permissions: ['grooming.queue.read'],
    confirmationPolicy: 'none',
    readOnlyHint: true,
    async handler(ctx) {
      return handleListPending(toVoiceScope(ctx));
    },
  });

  registerAction({
    id: GROOMING_ACTION_IDS.start,
    description:
      'Inicia o atendimento de banho/tosa de um pet pelo nome. Use this when the user asks to start a bath or grooming. Does not create appointments.',
    kind: 'write',
    inputSchema: petNameSchema.extend({
      pet_name: z.string().min(1),
    }),
    permissions: ['grooming.queue.manage'],
    confirmationPolicy: 'explicit_command',
    readOnlyHint: false,
    destructiveHint: false,
    async handler(ctx, input: { pet_name: string }) {
      return handleStartService(toVoiceScope(ctx), input.pet_name.trim());
    },
  });

  registerAction({
    id: GROOMING_ACTION_IDS.markReady,
    description:
      'Marca o atendimento de banho/tosa como pronto. No ChatGPT, confirmed do modelo é ignorado: a gravação só acontece depois da aprovação no PetMi. Na Alexa, a confirmação continua no ConfirmIntent.',
    kind: 'write',
    inputSchema: petNameSchema.extend({
      pet_name: z.string().min(1),
      confirmed: z.boolean().optional(),
      confirmation_id: z.string().uuid().optional(),
    }),
    permissions: ['grooming.queue.manage'],
    confirmationPolicy: 'server_challenge',
    readOnlyHint: false,
    destructiveHint: true,
    async handler(ctx, input: { pet_name: string; confirmed?: boolean; confirmation_id?: string }) {
      if (ctx.provider === 'chatgpt') {
        return handleMcpMarkReady(ctx, input);
      }
      return handleMarkReady(toVoiceScope(ctx), input.pet_name.trim(), Boolean(input.confirmed));
    },
  });

  registerAction({
    id: GROOMING_ACTION_IDS.finishBathHint,
    description:
      'Consulta o estágio real do banho e tosa. Diz se o atendimento ainda está em serviço ou já está pronto. Nunca marca o pet como pronto.',
    kind: 'read',
    inputSchema: petNameSchema,
    permissions: ['grooming.queue.read'],
    confirmationPolicy: 'none',
    readOnlyHint: true,
    destructiveHint: false,
    async handler(ctx, input: { pet_name?: string }) {
      return handleFinishBath(toVoiceScope(ctx), input.pet_name);
    },
  });
}
