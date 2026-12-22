import { z } from 'zod';
import { ensureActionsRegistered } from '../../hub/actions/registerAll';
import { listActions, getAction } from '../../hub/actions/registry';
import { executeAction } from '../../hub/actions/executeAction';
import type { ActionContext } from '../../hub/actions/types';
import { isPetmiMcpClinicalEnabled } from './mcpFeatureFlags';

function zodToJsonSchema(schema: z.ZodTypeAny): Record<string, unknown> {
  try {
    return z.toJSONSchema(schema) as Record<string, unknown>;
  } catch {
    return { type: 'object', properties: {} };
  }
}

function clinicalToolVisible(actionId: string): boolean {
  if (!actionId.startsWith('clinical.')) return true;
  return isPetmiMcpClinicalEnabled();
}

export function listMcpTools() {
  ensureActionsRegistered();
  return listActions()
    .filter((a) => !a.mcpHidden && clinicalToolVisible(a.id))
    .map((a) => ({
      name: a.id,
      description: a.description,
      inputSchema: zodToJsonSchema(a.inputSchema),
      ...(a.mcpOutputSchema ? { outputSchema: a.mcpOutputSchema } : {}),
      ...(a.mcpMeta ? { _meta: a.mcpMeta } : {}),
      annotations: {
        readOnlyHint: a.readOnlyHint,
        destructiveHint: a.destructiveHint ?? false,
        openWorldHint: false,
      },
    }));
}

export function scopeAllowsAction(scopes: string[] | undefined, actionId: string): boolean {
  if (!scopes || scopes.length === 0) return false;
  if (actionId === 'auth.whoami') return true;
  if (actionId.startsWith('grooming.')) {
    const readOnly =
      actionId === 'grooming.list_active_appointments' ||
      actionId === 'grooming.finish_bath_hint' ||
      actionId === 'grooming.get_attendance';
    if (readOnly) return scopes.includes('petmi.grooming.read') || scopes.includes('petmi.grooming.write');
    return scopes.includes('petmi.grooming.write');
  }
  if (actionId.startsWith('clinical.')) {
    if (!isPetmiMcpClinicalEnabled()) return false;
    ensureActionsRegistered();
    const def = getAction(actionId);
    if (!def) return false;
    if (def.kind === 'write') {
      if (actionId === 'clinical.open_context' || actionId === 'clinical.get_active_encounter') {
        return scopes.includes('petmi.clinical.read') || scopes.includes('petmi.clinical.write');
      }
      return scopes.includes('petmi.clinical.write');
    }
    return scopes.includes('petmi.clinical.read') || scopes.includes('petmi.clinical.write');
  }
  return false;
}

export async function callMcpTool(opts: {
  name: string;
  args: unknown;
  context: ActionContext;
  scopes?: string[];
  idempotencyKey?: string | null;
  idempotencyRequestHash?: string | null;
}): Promise<{
  content: Array<{ type: 'text'; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}> {
  ensureActionsRegistered();
  const def = getAction(opts.name);
  if (!def || def.mcpHidden) {
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            status: 'forbidden',
            message: def?.mcpHidden
              ? 'Esta ferramenta foi desligada. Use o catálogo atual.'
              : 'Tool desconhecida',
          }),
        },
      ],
      isError: true,
    };
  }
  if (opts.name.startsWith('clinical.') && !isPetmiMcpClinicalEnabled()) {
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            status: 'forbidden',
            message: 'As ferramentas clínicas do assistente estão desligadas.',
          }),
        },
      ],
      isError: true,
    };
  }
  if (!scopeAllowsAction(opts.scopes, opts.name)) {
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({ status: 'forbidden', message: 'Escopo OAuth insuficiente para esta ferramenta.' }),
        },
      ],
      isError: true,
    };
  }

  const result = await executeAction({
    actionId: opts.name,
    params: opts.args ?? {},
    context: opts.context,
    idempotencyKey: opts.idempotencyKey,
    idempotencyRequestHash: opts.idempotencyRequestHash,
  });

  const profile =
    opts.name === 'auth.whoami' && result.status === 'executed' && result.data?.profile
      ? (result.data.profile as Record<string, unknown>)
      : undefined;

  return {
    content: [{ type: 'text', text: JSON.stringify(result) }],
    ...(profile ? { structuredContent: profile } : {}),
    isError: result.status === 'forbidden' || result.status === 'unauthorized',
  };
}

export const MCP_SERVER_INFO = {
  name: 'petmi-hub',
  version: '0.3.7',
  instructions:
    'PetMi Hub. Comece com auth.whoami para confirmar a conta, a clínica, a unidade e o ambiente. Use grooming.* para banho e tosa. A fila devolve pet, estágio, horário e serviço. get_attendance mostra checklist e, conforme a permissão, adicionais para lançar ou serviços para pedir à recepção. set_checklist_item marca só item existente. add_extra não grava na primeira chamada: com hub.appointments.write lança na comanda; sem essa permissão pede o serviço à recepção. Se houver tipo, informe variant. Mostre o resumo e peça confirmação nesta conversa. Só chame de novo com confirmation_id depois da confirmação. Recusa: cancel_add_extra. mark_ready não grava na primeira chamada: mostre o resumo e peça confirmação nesta conversa. Só chame de novo com pet_name e confirmation_id depois dessa confirmação. Recusa: cancel_mark_ready. Não envie link, login nem JSON. O atendimento aberto no Hub é a fonte única do prontuário. Rascunho clínico é só buffer: patch_draft não grava. Use somente field_catalog devolvido por open_context ou get_draft. Texto: append complementa, replace corrige. Chips de lista usam add/remove e a chave canônica, não o rótulo. Chip único também usa a chave do Hub: dor leve é mild. Não invente campo. Campos omitidos não se apagam. prepare_save congela o payload. Mostre o resumo em português e peça confirmação nesta conversa. Só chame confirm_save depois dessa confirmação, com confirmation_id e draft_id. Não envie link, login nem JSON. Uma chamada de ferramenta não prova aprovação humana. Sempre passe context_id ou draft_id. Nunca invente dado clínico. Não finalize, reabra, emita documento nem exclua registro. list_solicitations lê receita, exames e encaminhamentos do atendimento aberto. add_prescription_items, add_exam_requests e add_referral só incluem itens pendentes no atendimento aberto e não gravam na primeira chamada: mostre o resumo e peça confirmação nesta conversa. Só chame de novo com os mesmos dados e confirmation_id depois da confirmação. Recusa: cancel_prescription_items, cancel_exam_requests ou cancel_referral. Não emita PDF nem link validável, não envie ao tutor e não altere receita já emitida. Solicitação de exame não gera cobrança; exame externo é a guia de solicitação. A emissão continua com o veterinário no Hub. list_active_encounters lista os atendimentos clínicos abertos nesta unidade, com pet, tutor, início, veterinário e status, sem precisar informar o nome do pet. list_hospitalizations só lista quem já está internado nesta unidade. get_hospitalization lê a ficha: leito, eventos, plano e doses de hoje. record_hospitalization_event e complete_hospitalization_dose não gravam na primeira chamada: mostre o resumo e peça confirmação nesta conversa. Só chame de novo com confirmation_id. Recusa: cancel_hospitalization_event ou cancel_hospitalization_dose. Medicação do plano não vira evento avulso. Evento avulso não lança cobrança. Dose administrada segue o fluxo do Hub. Não interna, não dá alta e não prescreve. finish_bath_hint só lê o estágio real e nunca marca o pet como pronto.',
};
