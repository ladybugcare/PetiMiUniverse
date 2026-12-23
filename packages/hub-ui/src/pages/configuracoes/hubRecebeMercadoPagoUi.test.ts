import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  disconnectBlockedMessage,
  infinitePayConnectionMeta,
  mercadoPagoAccountLabel,
  mercadoPagoActions,
  mercadoPagoChargeMeta,
  mercadoPagoNeedsAttention,
  mercadoPagoStatusMeta,
  providerCardsStartOpen,
  oauthReturnFeedback,
  responseContainsRecebeSecrets,
  responseContainsRecebeTechnicalMeta,
} from './hubRecebeMercadoPagoUi';

const connected = {
  status: 'connected',
  account_nickname: 'CLINICAEXEMPLO',
  user_id_suffix: '0685',
  charges_available: false as const,
  pending_operations: false,
  disconnect_blocked: false,
};

describe('hubRecebeMercadoPagoUi', () => {
  it('traduz o retorno de sucesso, cancelamento e falha', () => {
    expect(oauthReturnFeedback('?mp_oauth=ok')?.kind).toBe('ok');
    expect(oauthReturnFeedback('mp_oauth=cancel')?.message).toMatch(/cancelada/);
    expect(oauthReturnFeedback('mp_oauth=error')?.kind).toBe('error');
    expect(oauthReturnFeedback('mp_oauth=error&code=RECEBE_MP_ACCOUNT_IN_USE')?.message).toBe(
      'Esta conta Mercado Pago já está vinculada a outro estabelecimento no PetMi.',
    );
    expect(oauthReturnFeedback('')).toBeNull();
  });

  it('diferencia conta conectada, falha de leitura e provedor sem cobrança', () => {
    expect(mercadoPagoStatusMeta({ oauthEnabled: true, connection: connected }).badge).toBe('Conectada');
    expect(mercadoPagoStatusMeta({ oauthEnabled: false, connection: connected }).badge).toBe('Conectada');
    expect(
      mercadoPagoStatusMeta({
        oauthEnabled: true,
        connection: { ...connected, status: 'status_unavailable' },
      }).label,
    ).toMatch(/indisponível/);
    expect(mercadoPagoStatusMeta({ oauthEnabled: true, connection: { ...connected, status: 'revoked' } }).badge).toBe(
      'Revogada',
    );
    expect(
      mercadoPagoStatusMeta({ oauthEnabled: true, connection: { ...connected, status: 'verification_required' } }).label,
    ).toMatch(/Verificação/);
    expect(mercadoPagoChargeMeta({ chargesAvailable: false }).badge).toBe('Cobranças indisponíveis');
    expect(infinitePayConnectionMeta({ configured: true }).badge).toBe('Configurada');
    expect(mercadoPagoNeedsAttention(connected)).toBe(false);
    expect(mercadoPagoNeedsAttention({ ...connected, status: 'not_connected' })).toBe(true);
    expect(mercadoPagoNeedsAttention({ ...connected, status: 'status_unavailable' })).toBe(true);
    expect(mercadoPagoNeedsAttention({ ...connected, pending_operations: true })).toBe(true);
    expect(
      providerCardsStartOpen({
        mobile: true,
        infinitePayConfigured: true,
        mercadoPago: connected,
      }),
    ).toEqual({ infinitePay: false, mercadoPago: false });
    expect(
      providerCardsStartOpen({
        mobile: true,
        infinitePayConfigured: true,
        infinitePayDirty: true,
        mercadoPago: { ...connected, pending_operations: true },
      }),
    ).toEqual({ infinitePay: true, mercadoPago: true });
  });

  it('identifica a conta sem expor identificador completo', () => {
    expect(mercadoPagoAccountLabel(connected)).toBe('CLINICAEXEMPLO · final 0685');
    expect(mercadoPagoAccountLabel({ ...connected, account_nickname: null })).toBe('Conta final 0685');
    expect(mercadoPagoAccountLabel({ ...connected, status: 'status_unavailable' })).toBeNull();
  });

  it('esconde conexão sem flag OAuth e mantém desconexão da conta existente', () => {
    expect(
      mercadoPagoActions({
        canManage: false,
        oauthEnabled: true,
        chargesAvailable: false,
        connection: connected,
      }),
    ).toEqual({
      connect: false,
      reconnect: false,
      deactivate: false,
      disconnect: false,
    });
    expect(
      mercadoPagoActions({
        canManage: true,
        oauthEnabled: false,
        chargesAvailable: false,
        connection: connected,
      }),
    ).toEqual({
      connect: false,
      reconnect: false,
      deactivate: false,
      disconnect: true,
    });
    expect(
      mercadoPagoActions({
        canManage: true,
        oauthEnabled: true,
        chargesAvailable: false,
        connection: connected,
      }).deactivate,
    ).toBe(false);
    expect(
      mercadoPagoActions({
        canManage: true,
        oauthEnabled: true,
        chargesAvailable: true,
        connection: connected,
      }).deactivate,
    ).toBe(true);
    expect(
      mercadoPagoActions({
        canManage: true,
        oauthEnabled: true,
        chargesAvailable: false,
        connection: { ...connected, status: 'not_connected' },
      }).connect,
    ).toBe(true);
  });

  it('explica o bloqueio da desconexão somente quando ele existe', () => {
    expect(disconnectBlockedMessage({ ...connected, disconnect_blocked: true, pending_operations: true })).toMatch(
      /impedida/,
    );
    expect(disconnectBlockedMessage(connected)).toBeNull();
  });

  it('recusa respostas com credencial, token ou metadado técnico', () => {
    expect(responseContainsRecebeSecrets({ connection: connected })).toBe(false);
    expect(responseContainsRecebeSecrets({ access_token: 'nao-deve-aparecer' })).toBe(true);
    expect(responseContainsRecebeTechnicalMeta({ connection: connected })).toBe(false);
    expect(responseContainsRecebeTechnicalMeta({ live_mode: false, scopes: ['read'] })).toBe(true);
  });

  it('reorganiza a página em cards de provedor e preserva a InfinitePay', () => {
    const page = readFileSync(path.resolve(__dirname, './HubRecebeSettingsPage.tsx'), 'utf8');
    expect(page).toContain('InfiniteTag');
    expect(page).toContain('putInfinitePayConfig');
    expect(page).toContain('Conectar Mercado Pago');
    expect(page).toContain('HubRecebeProviderLogo');
    expect(page).toContain('Como configurar a InfinitePay');
    expect(page).toContain('Conta da clínica');
    expect(page).toContain('Não salvo');
    expect(page).toContain('Gerencie suas contas e formas de recebimento.');
    const dirtyDecl = page.indexOf('const dirty =');
    const dirtyEffect = page.indexOf('if (dirty) setInfinitePayOpen(true);');
    expect(dirtyDecl).toBeGreaterThan(-1);
    expect(dirtyEffect).toBeGreaterThan(dirtyDecl);
    expect(page).toContain('Reconectar conta');
    expect(page).toContain('Desconectar conta');
    expect(page).toContain('Abrir');
    expect(page).not.toContain('Desconectar definitivamente');
    expect(page).not.toContain('Sem cobrança');
    expect(page).not.toContain('Client Secret');
    expect(page).not.toContain('homologação');
    expect(page).not.toContain('access_token');
    expect(page).not.toContain('InfinitePay conectada');
  });
});
