import { z } from 'zod';
import { verifyAdmin } from '../../../middleware/authMiddleware.js';
import {
  assertCronSecretHeader,
  canReprocessPlatformBillingInbox,
  isPlatformAdminRole,
} from '../hubSubscriptionController.js';
import { shouldApplyRemotePreapprovalStatus } from '../hubPlatformBillingProcessor.js';

const checkoutBody = z
  .object({
    plan_slug: z.string().trim().min(2).max(50),
    idempotency_key: z.string().trim().min(8).max(128).optional(),
  })
  .strict();

const adminPatchBody = z
  .object({
    is_beta: z.boolean().optional(),
    override_monthly_cents: z.number().int().min(0).nullable().optional(),
    enabled_modules: z.array(z.string()).optional(),
    status: z
      .enum(['beta', 'trialing', 'past_due', 'canceled', 'pending_payment', 'suspended'])
      .optional(),
  })
  .strict();

function runVerifyAdmin(role: string | undefined): { status: number; body: unknown } {
  const req = { user: role === undefined ? undefined : { id: 'u1', role } } as never;
  let status = 200;
  let body: unknown = null;
  const res = {
    status(code: number) {
      status = code;
      return this;
    },
    json(payload: unknown) {
      body = payload;
      return this;
    },
  } as never;
  let nextCalled = false;
  verifyAdmin(req, res, (() => {
    nextCalled = true;
  }) as never);
  return { status: nextCalled ? 200 : status, body };
}

describe('Fase 1C — autorização billing SaaS', () => {
  it('admin plataforma autorizado passa verifyAdmin', () => {
    expect(runVerifyAdmin('admin').status).toBe(200);
    expect(runVerifyAdmin('ADMIN').status).toBe(200);
    expect(isPlatformAdminRole('admin')).toBe(true);
  });

  it('CADMIN e colaborador NÃO passam verifyAdmin (rotas /admin)', () => {
    expect(runVerifyAdmin('CADMIN').status).toBe(403);
    expect(runVerifyAdmin('clinic').status).toBe(403);
    expect(runVerifyAdmin('staff').status).toBe(403);
    expect(runVerifyAdmin(undefined).status).toBe(401);
    expect(isPlatformAdminRole('CADMIN')).toBe(false);
  });

  it('checkout rejeita mass-assignment de preço/entitlements/mp ids/clinic_id', () => {
    expect(checkoutBody.safeParse({ plan_slug: 'solo', monthly_price_cents: 1 }).success).toBe(false);
    expect(checkoutBody.safeParse({ plan_slug: 'solo', enabled_modules: ['clinic'] }).success).toBe(
      false,
    );
    expect(checkoutBody.safeParse({ plan_slug: 'solo', mp_preapproval_id: 'x' }).success).toBe(false);
    expect(checkoutBody.safeParse({ plan_slug: 'solo', clinic_id: 'other' }).success).toBe(false);
    expect(checkoutBody.safeParse({ plan_slug: 'solo', is_beta: true }).success).toBe(false);
    expect(checkoutBody.safeParse({ plan_slug: 'solo' }).success).toBe(true);
  });

  it('admin patch rejeita mp ids, vigência, clinic_id e status=active', () => {
    expect(
      adminPatchBody.safeParse({ is_beta: true, mp_preapproval_id: 'hack' }).success,
    ).toBe(false);
    expect(
      adminPatchBody.safeParse({
        override_monthly_cents: 9900,
        current_period_end: '2099-01-01',
      }).success,
    ).toBe(false);
    expect(adminPatchBody.safeParse({ clinic_id: 'other' }).success).toBe(false);
    expect(adminPatchBody.safeParse({ status: 'active' }).success).toBe(false);
    expect(adminPatchBody.safeParse({ status: 'suspended' }).success).toBe(true);
    expect(adminPatchBody.safeParse({ override_monthly_cents: 9900 }).success).toBe(true);
  });

  it('reprocess: só admin plataforma ou CRON_SECRET', () => {
    expect(
      canReprocessPlatformBillingInbox({
        role: 'admin',
        cronSecretEnv: 's3cret',
        cronHeader: '',
      }),
    ).toBe(true);
    expect(
      canReprocessPlatformBillingInbox({
        role: 'CADMIN',
        cronSecretEnv: 's3cret',
        cronHeader: 's3cret',
      }),
    ).toBe(true);
    expect(
      canReprocessPlatformBillingInbox({
        role: 'CADMIN',
        cronSecretEnv: 's3cret',
        cronHeader: 'wrong',
      }),
    ).toBe(false);
    expect(
      canReprocessPlatformBillingInbox({
        role: 'clinic',
        cronSecretEnv: 's3cret',
        cronHeader: undefined,
      }),
    ).toBe(false);
    expect(
      canReprocessPlatformBillingInbox({
        role: 'admin',
        cronSecretEnv: undefined,
        cronHeader: undefined,
      }),
    ).toBe(true);
  });

  it('CRON_SECRET ausente ou inválido falha', () => {
    expect(assertCronSecretHeader(undefined, 'x')).toBe(false);
    expect(assertCronSecretHeader('', 'x')).toBe(false);
    expect(assertCronSecretHeader('abc', undefined)).toBe(false);
    expect(assertCronSecretHeader('abc', 'wrong')).toBe(false);
    expect(assertCronSecretHeader('abc', 'abc')).toBe(true);
  });

  it('leitura remota stale não rebaixa authorized→pending nem un-cancela', () => {
    expect(shouldApplyRemotePreapprovalStatus('authorized', 'pending')).toBe(false);
    expect(shouldApplyRemotePreapprovalStatus('canceled', 'pending')).toBe(false);
    expect(shouldApplyRemotePreapprovalStatus('authorized', 'paused')).toBe(true);
    expect(shouldApplyRemotePreapprovalStatus('authorized', 'cancelled')).toBe(true);
    expect(shouldApplyRemotePreapprovalStatus(null, 'pending')).toBe(true);
  });

  it('matriz: CADMIN próprio tenant vs outro (tenant vem do clinic_users, não do body)', () => {
    // clinicForUser resolve clinic_id do vínculo autenticado — body.clinic_id é ignorado no checkout (.strict).
    const forged = checkoutBody.safeParse({
      plan_slug: 'solo',
      clinic_id: '00000000-0000-0000-0000-000000000099',
    });
    expect(forged.success).toBe(false);
  });
});
