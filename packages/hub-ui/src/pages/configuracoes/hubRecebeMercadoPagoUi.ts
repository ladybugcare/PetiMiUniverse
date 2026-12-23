export type MercadoPagoUiConnection = {
  status: string;
  account_nickname: string | null;
  user_id_suffix: string | null;
  charges_available?: boolean;
  verification_required?: boolean;
  manual_reconciliation_required?: boolean;
  pending_operations?: boolean;
  disconnect_blocked?: boolean;
};

export type MercadoPagoUiMeta = {
  label: string;
  hint: string;
  badge: string;
  tone: 'ok' | 'warn' | 'blocked' | 'error';
};

const SECRET_PATTERN = /(access_token|refresh_token|client_secret|authorization_code|api_key|live_mode|"scopes")/i;
const TECHNICAL_PATTERN = /(live_mode|"scopes"|connected_at)/i;

export function oauthReturnFeedback(search: string): { kind: 'ok' | 'cancel' | 'error'; message: string } | null {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const result = params.get('mp_oauth');
  if (!result) return null;
  if (result === 'ok') {
    return { kind: 'ok', message: 'Conta Mercado Pago conectada. Este provedor ainda não está disponível para cobrança.' };
  }
  if (result === 'cancel') {
    return { kind: 'cancel', message: 'A conexão com o Mercado Pago foi cancelada. A conta não foi conectada.' };
  }
  if (params.get('code') === 'RECEBE_MP_ACCOUNT_IN_USE') {
    return {
      kind: 'error',
      message: 'Esta conta Mercado Pago já está vinculada a outro estabelecimento no PetMi.',
    };
  }
  return { kind: 'error', message: 'Não foi possível concluir a conexão com o Mercado Pago. Tente de novo.' };
}

export function mercadoPagoStatusMeta(opts: {
  oauthEnabled: boolean;
  connection: MercadoPagoUiConnection | null;
}): MercadoPagoUiMeta {
  const status = opts.connection?.status || 'not_connected';
  if (status === 'status_unavailable') {
    return {
      label: 'Status temporariamente indisponível',
      hint: 'Não foi possível consultar esta conta agora. A InfinitePay continua disponível.',
      badge: 'Indisponível',
      tone: 'warn',
    };
  }
  switch (status) {
    case 'connected':
      return {
        label: 'Conta conectada',
        hint: 'A conta da clínica está conectada.',
        badge: 'Conectada',
        tone: 'ok',
      };
    case 'authorization_in_progress':
      return {
        label: 'Conexão em andamento',
        hint: 'Conclua a conexão no Mercado Pago ou inicie de novo.',
        badge: 'Pendente',
        tone: 'warn',
      };
    case 'renewal_required':
      return {
        label: 'Reconexão necessária',
        hint: 'A conexão precisa ser renovada para continuar usando esta conta.',
        badge: 'Reconectar',
        tone: 'warn',
      };
    case 'reconnect_required':
      return {
        label: 'Reconexão necessária',
        hint: 'A conexão precisa ser refeita para voltar a usar esta conta.',
        badge: 'Reconectar',
        tone: 'warn',
      };
    case 'charges_disabled':
      return {
        label: 'Novas cobranças desativadas',
        hint: opts.connection?.pending_operations
          ? 'Novas cobranças estão bloqueadas. Há operações pendentes que ainda precisam de conferência.'
          : 'Novas cobranças estão bloqueadas. A conta continua disponível para consulta das operações existentes.',
        badge: 'Desativada',
        tone: 'warn',
      };
    case 'verification_required':
      return {
        label: 'Verificação necessária',
        hint: 'Não foi possível confirmar o estado da conexão. Verifique a conta antes de qualquer nova ação.',
        badge: 'Verificar',
        tone: 'warn',
      };
    case 'revoked':
      return {
        label: 'Acesso revogado',
        hint: opts.connection?.manual_reconciliation_required
          ? 'O Mercado Pago encerrou o acesso. Novas cobranças estão bloqueadas e há operações para conferir.'
          : 'O Mercado Pago encerrou o acesso. Reconecte a conta se quiser usar de novo.',
        badge: 'Revogada',
        tone: 'error',
      };
    case 'disconnected':
      return {
        label: 'Conta não conectada',
        hint: opts.oauthEnabled
          ? 'A conexão foi encerrada. Você pode conectar de novo quando quiser.'
          : 'A conexão foi encerrada. Novas conexões estão indisponíveis neste ambiente.',
        badge: 'Não conectada',
        tone: 'blocked',
      };
    default:
      return {
        label: 'Conta não conectada',
        hint: opts.oauthEnabled
          ? 'Conecte a conta Mercado Pago da clínica.'
          : 'Novas conexões com o Mercado Pago estão indisponíveis neste ambiente.',
        badge: 'Não conectada',
        tone: 'blocked',
      };
  }
}

export function mercadoPagoChargeMeta(opts: {
  chargesAvailable: boolean;
}): MercadoPagoUiMeta {
  if (opts.chargesAvailable) {
    return {
      label: 'Disponível para cobrança',
      hint: 'Este provedor pode ser usado para cobrar.',
      badge: 'Cobrança ativa',
      tone: 'ok',
    };
  }
  return {
    label: 'Indisponível para cobrança',
    hint: 'A conta pode estar conectada sem liberar cobranças por este provedor.',
      badge: 'Cobranças indisponíveis',
    tone: 'blocked',
  };
}

export function mercadoPagoNeedsAttention(connection: MercadoPagoUiConnection | null): boolean {
  const status = connection?.status || 'not_connected';
  if (connection?.pending_operations || connection?.disconnect_blocked || connection?.manual_reconciliation_required) {
    return true;
  }
  if (connection?.verification_required || status === 'status_unavailable') return true;
  return !['connected', 'charges_disabled'].includes(status);
}

export function infinitePayNeedsAttention(opts: { configured: boolean; dirty?: boolean }): boolean {
  return !opts.configured || opts.dirty === true;
}

export function providerCardsStartOpen(opts: {
  mobile: boolean;
  infinitePayConfigured: boolean;
  infinitePayDirty?: boolean;
  mercadoPago: MercadoPagoUiConnection | null;
}): { infinitePay: boolean; mercadoPago: boolean } {
  if (opts.mobile) {
    return {
      infinitePay: infinitePayNeedsAttention({
        configured: opts.infinitePayConfigured,
        dirty: opts.infinitePayDirty,
      }),
      mercadoPago: mercadoPagoNeedsAttention(opts.mercadoPago),
    };
  }
  return {
    infinitePay: !opts.infinitePayConfigured || opts.infinitePayDirty === true,
    mercadoPago: mercadoPagoNeedsAttention(opts.mercadoPago),
  };
}

export function infinitePayConnectionMeta(opts: { configured: boolean }): MercadoPagoUiMeta {
  if (opts.configured) {
    return {
      label: 'Conta configurada',
      hint: 'A InfinitePay está pronta para o link ao tutor e a aproximação.',
      badge: 'Configurada',
      tone: 'ok',
    };
  }
  return {
    label: 'Conta pendente',
    hint: 'Informe a InfiniteTag e a API Key para configurar a InfinitePay.',
    badge: 'Pendente',
    tone: 'blocked',
  };
}

export function mercadoPagoAccountLabel(connection: MercadoPagoUiConnection | null): string | null {
  if (!connection || connection.status === 'status_unavailable') return null;
  const nickname = String(connection.account_nickname || '').trim();
  const suffix = String(connection.user_id_suffix || '').trim();
  if (nickname && suffix) return `${nickname} · final ${suffix}`;
  if (nickname) return nickname;
  if (suffix) return `Conta final ${suffix}`;
  return null;
}

export function mercadoPagoActions(opts: {
  canManage: boolean;
  oauthEnabled: boolean;
  chargesAvailable: boolean;
  connection: MercadoPagoUiConnection | null;
}): {
  connect: boolean;
  reconnect: boolean;
  deactivate: boolean;
  disconnect: boolean;
} {
  const status = opts.connection?.status || 'not_connected';
  if (!opts.canManage || status === 'status_unavailable') {
    return { connect: false, reconnect: false, deactivate: false, disconnect: false };
  }
  return {
    connect:
      opts.oauthEnabled && ['not_connected', 'disconnected', 'authorization_in_progress'].includes(status),
    reconnect:
      opts.oauthEnabled &&
      ['reconnect_required', 'revoked', 'renewal_required', 'verification_required', 'connected', 'charges_disabled'].includes(
        status,
      ),
    deactivate: opts.chargesAvailable && ['connected', 'renewal_required'].includes(status),
    disconnect: !['not_connected', 'disconnected'].includes(status),
  };
}

export function disconnectBlockedMessage(connection: MercadoPagoUiConnection | null): string | null {
  if (!connection?.disconnect_blocked) return null;
  return 'A desconexão definitiva está impedida enquanto houver operação pendente que dependa desta conta.';
}

export function responseContainsRecebeSecrets(payload: unknown): boolean {
  return SECRET_PATTERN.test(JSON.stringify(payload ?? {}));
}

export function responseContainsRecebeTechnicalMeta(payload: unknown): boolean {
  return TECHNICAL_PATTERN.test(JSON.stringify(payload ?? {}));
}
