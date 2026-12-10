/**
 * Inventário e wiring de continuidade (Fase 1D/1E follow-up).
 *
 * Encerramento contratual ≠ fim operacional.
 * Com HUB_CONTINUITY_ENFORCE=1: nova operação sem entidade ativa = deny.
 * Sem a flag: fail-open legado (não ligar para clientes existentes sem homologação).
 *
 * CONTINUITY_WIRING_COMPLETE=true quando o inventário abaixo cobre as rotas mutantes SaaS
 * sujeitas a restrição comercial. Homologação ainda é bloqueador de go-live.
 */
import type { Request } from 'express';
import type { ContinuityEntityKind } from './hubCommercialAccess.js';

export const CONTINUITY_WIRING_COMPLETE = true;

export type ContinuityRouteClass = 'continuity' | 'new_operation' | 'billing_regularization';

type Rule = {
  class: ContinuityRouteClass;
  methods: string[];
  path: RegExp;
  kind?: ContinuityEntityKind;
  idFrom?: 'param' | 'body';
  bodyKey?: string;
  note: string;
};

/**
 * Inventário consolidado das superfícies mutantes relevantes.
 * new_operation: bloqueada sob continuity_only + enforce.
 * continuity: exige entidade ativa do mesmo tenant.
 * billing_regularization: nunca bloqueada pelo entitlement comercial.
 */
export const CONTINUITY_ROUTE_INVENTORY: Rule[] = [
  // —— Assinatura / regularização ——
  {
    class: 'billing_regularization',
    methods: ['GET', 'POST'],
    path: /\/subscription(\/|$)/,
    note: 'Consulta, checkout, sync, cancel/reativar',
  },

  // —— Clínica / continuidade ——
  {
    class: 'continuity',
    methods: ['PATCH', 'PUT', 'POST'],
    path: /\/hospitalizations\/([^/]+)/,
    kind: 'hospitalization',
    idFrom: 'param',
    note: 'Internação ativa: evoluções, alta, medicação, materiais',
  },
  {
    class: 'continuity',
    methods: ['POST'],
    path: /\/clinical\/(prescriptions|medications|exams|timeline|attachments)/,
    kind: 'hospitalization',
    idFrom: 'body',
    bodyKey: 'hub_hospitalization_id',
    note: 'Prescrição/exame vinculados à internação',
  },
  {
    class: 'continuity',
    methods: ['POST'],
    path: /\/clinical\/(prescriptions|medications|exams|timeline|attachments)/,
    kind: 'clinical_encounter',
    idFrom: 'body',
    bodyKey: 'hub_encounter_id',
    note: 'Prescrição/exame vinculados ao encounter',
  },
  {
    class: 'continuity',
    methods: ['PATCH', 'PUT', 'POST'],
    path: /\/encounters\/([^/]+)/,
    kind: 'clinical_encounter',
    idFrom: 'param',
    note: 'Encounter em andamento',
  },
  {
    class: 'new_operation',
    methods: ['POST'],
    path: /\/encounters\/?$/,
    note: 'Abrir novo atendimento',
  },
  {
    class: 'new_operation',
    methods: ['POST'],
    path: /\/hospitalizations\/?$/,
    note: 'Abrir nova internação',
  },
  {
    class: 'new_operation',
    methods: ['POST'],
    path: /\/appointments(\/batch)?\/?$/,
    note: 'Novo agendamento',
  },
  {
    class: 'continuity',
    methods: ['PATCH', 'PUT', 'DELETE'],
    path: /\/appointments\/([^/]+)/,
    kind: 'appointment',
    idFrom: 'param',
    note: 'Cancelar/ajustar agendamento existente (consulta/comunicação; sem nova op)',
  },

  // —— Banho e tosa ——
  {
    class: 'continuity',
    methods: ['PATCH', 'PUT', 'POST'],
    path: /\/grooming\/sessions\/([^/]+)/,
    kind: 'grooming_service',
    idFrom: 'param',
    note: 'Sessão em andamento: etapas, finalização, entrega',
  },
  {
    class: 'new_operation',
    methods: ['POST'],
    path: /\/grooming\/sessions\/?$/,
    note: 'Iniciar novo banho/tosa',
  },

  // —— Hotel / creche ——
  {
    class: 'continuity',
    methods: ['PATCH', 'PUT', 'POST'],
    path: /\/boarding\/reservations\/([^/]+)/,
    kind: 'boarding_stay',
    idFrom: 'param',
    note: 'Estadia ativa: cuidados, check-out, cobrança',
  },
  {
    class: 'new_operation',
    methods: ['POST'],
    path: /\/boarding\/reservations\/?$/,
    note: 'Nova reserva/estadia',
  },

  // —— Leva e traz ——
  {
    class: 'continuity',
    methods: ['PATCH', 'PUT', 'POST'],
    path: /\/pickup\/(routes|stops)\/([^/]+)/,
    kind: 'transport_trip',
    idFrom: 'param',
    note: 'Rota/parada iniciada',
  },
  {
    class: 'new_operation',
    methods: ['POST'],
    path: /\/pickup\/routes\/?$/,
    note: 'Nova rota de transporte',
  },

  // —— Financeiro operacional ——
  {
    class: 'continuity',
    methods: ['POST', 'PATCH'],
    path: /\/finance\/(receivables|payments)/,
    kind: 'receivable',
    idFrom: 'body',
    bodyKey: 'receivable_id',
    note: 'Recebimento/estorno de recebível existente',
  },
  {
    class: 'continuity',
    methods: ['POST', 'PATCH'],
    path: /\/finance\/cash/,
    kind: 'cash_session',
    idFrom: 'body',
    bodyKey: 'cash_session_id',
    note: 'Fechamento/ajuste de caixa aberto',
  },
  {
    class: 'continuity',
    methods: ['POST', 'PATCH'],
    path: /\/comandas\/([^/]+)/,
    kind: 'open_comanda',
    idFrom: 'param',
    note: 'Fechar/ajustar comanda aberta',
  },
  {
    class: 'new_operation',
    methods: ['POST'],
    path: /\/comandas\/?$/,
    note: 'Abrir comanda nova sem vínculo',
  },
];

function requestPath(req: Request): string {
  // Evita concatenar originalUrl (duplicaria segmentos e geraria falso positivo).
  return `${req.baseUrl || ''}${req.route?.path || req.path || ''}` || String(req.originalUrl || '');
}

export function classifyMutatingRoute(req: Request): ContinuityRouteClass | null {
  const path = requestPath(req);
  const method = String(req.method || 'GET').toUpperCase();
  // Preferir new_operation / billing antes de continuity (create vs update).
  const ordered = [
    ...CONTINUITY_ROUTE_INVENTORY.filter((r) => r.class !== 'continuity'),
    ...CONTINUITY_ROUTE_INVENTORY.filter((r) => r.class === 'continuity'),
  ];
  for (const rule of ordered) {
    if (!rule.methods.includes(method)) continue;
    if (!rule.path.test(path)) continue;
    return rule.class;
  }
  return null;
}

export function resolveContinuityBinding(
  req: Request,
): { kind: ContinuityEntityKind; entityId: string } | null {
  const path = requestPath(req);
  const method = String(req.method || 'GET').toUpperCase();
  for (const rule of CONTINUITY_ROUTE_INVENTORY) {
    if (rule.class !== 'continuity') continue;
    if (!rule.methods.includes(method) || !rule.path.test(path) || !rule.kind) continue;
    if (rule.idFrom === 'param') {
      const fromPath = path.match(rule.path)?.[1] || path.match(rule.path)?.[2];
      const id = String(req.params?.id || fromPath || '').trim();
      if (id && id !== 'undefined') return { kind: rule.kind, entityId: id };
    } else if (rule.bodyKey) {
      const raw = (req.body as Record<string, unknown> | undefined)?.[rule.bodyKey];
      const id = raw != null ? String(raw).trim() : '';
      if (id) return { kind: rule.kind, entityId: id };
    }
  }
  return null;
}

/** Sob enforce: new_operation sem binding → deny. */
export function isNewOperationBlockedUnderEnforce(req: Request): boolean {
  return classifyMutatingRoute(req) === 'new_operation';
}
