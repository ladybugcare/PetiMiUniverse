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
      annotations: {
        readOnlyHint: a.readOnlyHint,
        destructiveHint: a.destructiveHint ?? false,
        openWorldHint: false,
      },
    }));
}

export function scopeAllowsAction(scopes: string[] | undefined, actionId: string): boolean {
  if (!scopes || scopes.length === 0) return false;
  if (actionId.startsWith('grooming.')) {
    const readOnly =
      actionId === 'grooming.list_active_appointments' || actionId === 'grooming.finish_bath_hint';
    if (readOnly) return scopes.includes('petmi.grooming.read') || scopes.includes('petmi.grooming.write');
    return scopes.includes('petmi.grooming.write');
  }
  if (actionId.startsWith('clinical.')) {
    if (!isPetmiMcpClinicalEnabled()) return false;
    const write =
      actionId.includes('patch') ||
      actionId.includes('prepare') ||
      actionId.includes('confirm') ||
      actionId.includes('open_context') ||
      actionId.includes('get_active');
    if (write) {
      if (actionId.includes('open_context') || actionId.includes('get_active')) {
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
}): Promise<{ content: Array<{ type: 'text'; text: string }>; isError?: boolean }> {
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

  return {
    content: [{ type: 'text', text: JSON.stringify(result) }],
    isError: result.status === 'forbidden' || result.status === 'unauthorized',
  };
}

export const MCP_SERVER_INFO = {
  name: 'petmi-hub',
  version: '0.2.0',
  instructions:
    'PetMi Hub. Use grooming.* for banho e tosa. Clinical drafts stay on the server until a human approves in PetMi. Always pass context_id or draft_id. Never invent clinical data. finish_bath_hint only reads the real grooming stage and never marks the pet ready.',
};
