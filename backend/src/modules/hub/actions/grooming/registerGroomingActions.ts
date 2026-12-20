import { z } from 'zod';
import { registerAction } from '../registry';
import { toVoiceScope } from '../context';
import {
  consumeConfirmation,
  createConfirmation,
  expireConfirmation,
  getConfirmation,
  releaseConfirmation,
} from '../confirmationStore';
import { confirmationApprovalUrl } from '../../../integrations/oauth/confirmUi';
import { isPetmiMcpGroomingHubApprovalRequired } from '../../../integrations/mcp/mcpFeatureFlags';
import {
  GROOMING_ACTION_IDS,
  handleFinishBath,
  handleListPending,
  handleMarkReady,
  handleStartService,
} from './groomingDomain';
import {
  applyGroomingExtra,
  loadGroomingAttendanceView,
  previewGroomingExtra,
  setGroomingChecklistItem,
} from './groomingAssistantOps';
import type { HubQuotePricingVariantInput } from '../../hubPricingResolve';
import type { ActionContext, ActionResult } from '../types';

const petNameSchema = z.object({
  pet_name: z.string().min(1).optional(),
  confirmed: z.boolean().optional(),
  confirmation_id: z.string().uuid().optional(),
});

function markReadyPreviewText(petName: string): string {
  return `${petName}: o atendimento de banho e tosa será marcado como pronto.`;
}

async function handleMcpMarkReady(
  ctx: ActionContext,
  input: { pet_name: string; confirmation_id?: string },
): Promise<ActionResult> {
  const preview = await handleMarkReady(toVoiceScope(ctx), input.pet_name.trim(), false);
  if (preview.status !== 'needs_confirmation') return preview;

  const petName = preview.petName ?? input.pet_name.trim();
  const sessionId = preview.sessionId ?? null;
  const hubApproval = isPetmiMcpGroomingHubApprovalRequired();

  if (!input.confirmation_id) {
    const payload = {
      pet_name: petName,
      session_id: sessionId,
    };
    const confirmation = await createConfirmation({
      userId: ctx.userId,
      clinicId: ctx.clinicId,
      unitId: ctx.unitId,
      actionId: GROOMING_ACTION_IDS.markReady,
      payload,
      entityIds: { session_id: sessionId },
      connectionId: ctx.connectionId,
      requiresHumanApproval: hubApproval,
      ttlMs: 5 * 60 * 1000,
    });
    if (hubApproval) {
      return {
        ...preview,
        confirmationId: confirmation.id,
        message: `${markReadyPreviewText(petName)} Aprove no PetMi: ${confirmationApprovalUrl(confirmation.id)}`,
        data: {
          confirmation_id: confirmation.id,
          approval_url: confirmationApprovalUrl(confirmation.id),
          preview: markReadyPreviewText(petName),
          expires_at: confirmation.expiresAt,
        },
      };
    }
    return {
      ...preview,
      confirmationId: confirmation.id,
      message: `${markReadyPreviewText(petName)} Peça ao profissional para confirmar nesta conversa. Só então chame grooming.mark_ready de novo com o mesmo pet_name e confirmation_id. Não envie link, login nem JSON. Uma chamada de ferramenta sozinha não prova a aprovação.`,
      data: {
        confirmation_id: confirmation.id,
        preview: markReadyPreviewText(petName),
        expires_at: confirmation.expiresAt,
      },
    };
  }

  const pending = await getConfirmation(input.confirmation_id);
  if (!pending || pending.actionId !== GROOMING_ACTION_IDS.markReady) {
    return { status: 'invalid_state', message: 'Confirmação não encontrada.' };
  }
  if (pending.connectionId && ctx.connectionId && pending.connectionId !== ctx.connectionId) {
    return { status: 'forbidden', message: 'A confirmação pertence a outra conexão.' };
  }
  if (pending.requiresHumanApproval && !pending.humanApprovedAt) {
    return {
      status: 'needs_confirmation',
      message: `Ainda falta a aprovação no PetMi: ${confirmationApprovalUrl(pending.id)}`,
      confirmationId: pending.id,
      petName,
      sessionId: sessionId ?? undefined,
      data: { approval_url: confirmationApprovalUrl(pending.id) },
    };
  }

  const frozenPet = String(pending.payload.pet_name || '').trim();
  const frozenSession = pending.payload.session_id == null ? null : String(pending.payload.session_id);
  if (!frozenPet || frozenPet !== petName || frozenSession !== sessionId) {
    return {
      status: 'invalid_state',
      message: 'O atendimento mudou depois da preparação. Peça a confirmação de novo.',
    };
  }

  const consumed = await consumeConfirmation({
    confirmationId: input.confirmation_id,
    userId: ctx.userId,
    clinicId: ctx.clinicId,
    unitId: ctx.unitId,
    actionId: GROOMING_ACTION_IDS.markReady,
    payload: pending.payload,
    connectionId: ctx.connectionId,
  });
  if (!consumed.ok) {
    const messages = {
      not_found: 'Confirmação não encontrada.',
      expired: 'Confirmação expirada. Prepare de novo.',
      mismatch: 'A confirmação não confere com este atendimento.',
      consumed: 'Esta confirmação já foi utilizada.',
      not_approved: 'Ainda falta a aprovação no PetMi.',
    } as const;
    return {
      status: consumed.reason === 'not_approved' ? 'needs_confirmation' : 'invalid_state',
      message: messages[consumed.reason],
    };
  }

  const written = await handleMarkReady(toVoiceScope(ctx), frozenPet, true);
  if (written.status !== 'executed' && written.status !== 'already_applied') {
    await releaseConfirmation(input.confirmation_id);
  }
  return written;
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
      'Lista pets aguardando ou em atendimento de banho e tosa hoje na unidade, com estágio, horário e serviço. Use this when the user asks who is waiting for a bath or grooming.',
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
      'Prepara marcar o banho/tosa como pronto. Não grava na primeira chamada. confirmed do modelo é ignorado. Mostre o resumo e peça confirmação nesta conversa. Só chame de novo com pet_name e confirmation_id depois dessa confirmação. Não envie link, login nem JSON. Na Alexa, a confirmação continua no ConfirmIntent.',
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
    id: GROOMING_ACTION_IDS.cancelReady,
    description:
      'Cancela a confirmação pendente de marcar pronto, sem alterar o banho e tosa. Use quando o profissional recusar.',
    kind: 'write',
    inputSchema: z.object({
      confirmation_id: z.string().uuid(),
    }),
    permissions: ['grooming.queue.manage'],
    confirmationPolicy: 'none',
    readOnlyHint: false,
    async handler(ctx, input: { confirmation_id: string }) {
      const pending = await getConfirmation(input.confirmation_id);
      if (!pending || pending.actionId !== GROOMING_ACTION_IDS.markReady) {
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
      await expireConfirmation(pending.id);
      return {
        status: 'executed',
        message: 'Confirmação cancelada. O banho e tosa não foi alterado.',
        data: { confirmation_id: pending.id },
      };
    },
  });

  registerAction({
    id: GROOMING_ACTION_IDS.getAttendance,
    description:
      'Mostra o atendimento de banho e tosa de um pet: estágio, checklist, adicionais já lançados e o que dá para fazer em seguida. Com hub.appointments.write lista adicionais para lançar. Sem essa permissão lista serviços que dá para pedir à recepção.',
    kind: 'read',
    inputSchema: z.object({ pet_name: z.string().min(1) }),
    permissions: ['grooming.queue.read'],
    confirmationPolicy: 'none',
    readOnlyHint: true,
    async handler(ctx, input: { pet_name: string }) {
      return loadGroomingAttendanceView(ctx, input.pet_name.trim());
    },
  });

  registerAction({
    id: GROOMING_ACTION_IDS.setChecklistItem,
    description:
      'Marca ou desmarca um item da checklist do atendimento de banho e tosa. Use o nome do item. Só aceita item que existe na checklist daquele atendimento.',
    kind: 'write',
    inputSchema: z.object({
      pet_name: z.string().min(1),
      item: z.string().min(1),
      done: z.boolean(),
    }),
    permissions: ['grooming.queue.manage'],
    confirmationPolicy: 'explicit_command',
    readOnlyHint: false,
    async handler(ctx, input: { pet_name: string; item: string; done: boolean }) {
      return setGroomingChecklistItem(ctx, {
        pet_name: input.pet_name.trim(),
        item: input.item.trim(),
        done: input.done,
      });
    },
  });

  registerAction({
    id: GROOMING_ACTION_IDS.addExtra,
    description:
      'Prepara adicional no banho e tosa. Quem tem hub.appointments.write lança na comanda. Quem só opera a fila pede o serviço à recepção. Não grava na primeira chamada. Se houver tipo, informe variant. Mostre o resumo e peça confirmação nesta conversa. Só chame de novo com os mesmos dados e confirmation_id depois da confirmação. Não envie link, login nem JSON.',
    kind: 'write',
    inputSchema: z.object({
      pet_name: z.string().min(1),
      addon_name: z.string().min(1),
      variant: z.string().min(1).optional(),
      confirmation_id: z.string().uuid().optional(),
      confirmed: z.boolean().optional(),
    }),
    permissions: ['grooming.queue.manage'],
    confirmationPolicy: 'server_challenge',
    readOnlyHint: false,
    destructiveHint: true,
    async handler(
      ctx,
      input: {
        pet_name: string;
        addon_name: string;
        variant?: string;
        confirmation_id?: string;
        confirmed?: boolean;
      },
    ) {
      const preview = await previewGroomingExtra(ctx, {
        pet_name: input.pet_name.trim(),
        addon_name: input.addon_name.trim(),
        variant: input.variant,
      });
      if (!preview.ok) return preview.result;

      if (ctx.provider !== 'chatgpt') {
        if (!input.confirmed) {
          return {
            status: 'needs_confirmation',
            message: preview.preview,
            petName: preview.petName,
            sessionId: preview.sessionId,
          };
        }
        return applyGroomingExtra(ctx, preview);
      }

      const hubApproval = isPetmiMcpGroomingHubApprovalRequired();
      if (!input.confirmation_id) {
        const confirmation = await createConfirmation({
          userId: ctx.userId,
          clinicId: ctx.clinicId,
          unitId: ctx.unitId,
          actionId: GROOMING_ACTION_IDS.addExtra,
          payload: {
            pet_name: preview.petName,
            session_id: preview.sessionId,
            addon_id: preview.addonId,
            addon_name: preview.addonName,
            pricing_variant: preview.pricingVariant,
            mode: preview.mode,
          },
          entityIds: { session_id: preview.sessionId },
          connectionId: ctx.connectionId,
          requiresHumanApproval: hubApproval,
          ttlMs: 5 * 60 * 1000,
        });
        if (hubApproval) {
          return {
            status: 'needs_confirmation',
            message: `${preview.preview} Aprove no PetMi: ${confirmationApprovalUrl(confirmation.id)}`,
            confirmationId: confirmation.id,
            petName: preview.petName,
            sessionId: preview.sessionId,
            data: {
              confirmation_id: confirmation.id,
              approval_url: confirmationApprovalUrl(confirmation.id),
              preview: preview.preview,
              expires_at: confirmation.expiresAt,
            },
          };
        }
        return {
          status: 'needs_confirmation',
          message: `${preview.preview} Peça ao profissional para confirmar nesta conversa. Só então chame grooming.add_extra de novo com os mesmos dados e confirmation_id. Não envie link, login nem JSON. Uma chamada de ferramenta sozinha não prova a aprovação.`,
          confirmationId: confirmation.id,
          petName: preview.petName,
          sessionId: preview.sessionId,
          data: {
            confirmation_id: confirmation.id,
            preview: preview.preview,
            expires_at: confirmation.expiresAt,
          },
        };
      }

      const pending = await getConfirmation(input.confirmation_id);
      if (!pending || pending.actionId !== GROOMING_ACTION_IDS.addExtra) {
        return { status: 'invalid_state', message: 'Confirmação não encontrada.' };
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
      if (
        String(pending.payload.session_id || '') !== preview.sessionId ||
        String(pending.payload.addon_id || '') !== preview.addonId ||
        String(pending.payload.pet_name || '') !== preview.petName ||
        String(pending.payload.mode || '') !== preview.mode
      ) {
        return {
          status: 'invalid_state',
          message: 'O adicional mudou depois da preparação. Peça a confirmação de novo.',
        };
      }

      const consumed = await consumeConfirmation({
        confirmationId: input.confirmation_id,
        userId: ctx.userId,
        clinicId: ctx.clinicId,
        unitId: ctx.unitId,
        actionId: GROOMING_ACTION_IDS.addExtra,
        payload: pending.payload,
        connectionId: ctx.connectionId,
      });
      if (!consumed.ok) {
        return {
          status: consumed.reason === 'not_approved' ? 'needs_confirmation' : 'invalid_state',
          message:
            consumed.reason === 'expired'
              ? 'Confirmação expirada. Prepare de novo.'
              : 'Esta confirmação não pode ser usada.',
        };
      }

      const written = await applyGroomingExtra(ctx, {
        sessionId: String(pending.payload.session_id),
        addonId: String(pending.payload.addon_id),
        pricingVariant: (pending.payload.pricing_variant as HubQuotePricingVariantInput | null) ?? null,
        petName: String(pending.payload.pet_name),
        addonName: String(pending.payload.addon_name),
        mode: pending.payload.mode === 'request' || pending.payload.mode === 'launch' ? pending.payload.mode : undefined,
      });
      if (written.status !== 'executed' && written.status !== 'already_applied') {
        await releaseConfirmation(input.confirmation_id);
      }
      return written;
    },
  });

  registerAction({
    id: GROOMING_ACTION_IDS.cancelExtra,
    description: 'Cancela a confirmação pendente de adicional ou pedido de serviço, sem alterar a comanda.',
    kind: 'write',
    inputSchema: z.object({ confirmation_id: z.string().uuid() }),
    permissions: ['grooming.queue.manage'],
    confirmationPolicy: 'none',
    readOnlyHint: false,
    async handler(ctx, input: { confirmation_id: string }) {
      const pending = await getConfirmation(input.confirmation_id);
      if (!pending || pending.actionId !== GROOMING_ACTION_IDS.addExtra) {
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
      await expireConfirmation(pending.id);
      return {
        status: 'executed',
        message: 'Confirmação cancelada. Nenhum adicional foi lançado nem pedido.',
        data: { confirmation_id: pending.id },
      };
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
