import { expect, test } from '@playwright/test';
import { ApiError, apiJson, waitForApi } from './helpers/api';
import { loginAs } from './helpers/auth';
import { e2eOpsNames, hubCadminCredentials, hubCstaffReceptionCredentials } from './helpers/env';
import { todayYmdSaoPaulo } from './helpers/provisionOps';
import { readProvisionedUsers } from './helpers/users';

type DayBoardItem = {
  appointment_id: string;
  session_id?: string | null;
  pet?: { id?: string | null; name?: string | null } | null;
  grooming_stage?: string | null;
};

type RequestableService = { id: string; name: string };
type DrawerExtra = { id: string; hub_service_type_id: string; name_snapshot: string };
type BoardItem = {
  id: string;
  kind: string;
  status: string;
  context?: { session_id?: string | null; hub_service_type_id?: string | null; extra_name?: string | null };
  pet?: { name?: string };
};

async function loginToken(email: string, password: string): Promise<string> {
  const res = await apiJson<{ session?: { access_token?: string } }>('/auth/login', {
    method: 'POST',
    body: { email, password },
  });
  const token = res.session?.access_token;
  if (!token) throw new Error('Login sem access_token');
  return token;
}

async function pollBoardExtra(opts: {
  token: string;
  clinicId: string;
  unitId: string;
  sessionId: string;
  serviceTypeId: string;
  timeoutMs?: number;
}): Promise<BoardItem> {
  const ymd = todayYmdSaoPaulo();
  const deadline = Date.now() + (opts.timeoutMs ?? 20_000);
  let lastCount = 0;
  while (Date.now() < deadline) {
    const board = await apiJson<{ items?: BoardItem[] }>(
      `/api/hub/reception/board?clinic_id=${encodeURIComponent(opts.clinicId)}&unit_id=${encodeURIComponent(opts.unitId)}&date=${ymd}`,
      { token: opts.token },
    );
    const items = board.items ?? [];
    lastCount = items.length;
    const hit = items.find(
      (i) =>
        i.kind === 'autorizar_extra' &&
        i.status === 'open' &&
        i.context?.session_id === opts.sessionId &&
        i.context?.hub_service_type_id === opts.serviceTypeId,
    );
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 800));
  }
  throw new Error(
    `Handoff autorizar_extra não apareceu no balcão (session=${opts.sessionId}, board=${lastCount} itens)`,
  );
}

/**
 * Smoke: salão pede serviço → balcão vê Autorizar extra (urgente) → Autorizar → extra na sessão.
 * Setup via API; validação urgente + ação no UI do balcão.
 */
test.describe('Banho & Tosa extra_request → balcão', () => {
  test('pedir extra aparece como urgente e autorizar lança na sessão', async ({ page }) => {
    test.setTimeout(120_000);
    const users = readProvisionedUsers();
    const creds = hubCadminCredentials();
    test.skip(!users?.clinicId || !users?.unitId || !creds, 'Provisionamento e2e / CADMIN ausente.');
    if (!users?.clinicId || !users?.unitId || !creds) return;

    await waitForApi();
    const token = await loginToken(creds.email, creds.password);
    const clinicId = users.clinicId;
    const unitId = users.unitId;
    const ymd = todayYmdSaoPaulo();
    const { petName } = e2eOpsNames();

    const day = await apiJson<{ items?: DayBoardItem[] }>(
      `/api/hub/grooming/day-board?clinic_id=${encodeURIComponent(clinicId)}&date=${ymd}&unit_id=${encodeURIComponent(unitId)}`,
      { token },
    );
    const items = day.items ?? [];
    const preferred =
      items.find((i) => i.pet?.name === petName && i.appointment_id) ||
      items.find((i) => i.appointment_id);
    test.skip(!preferred, 'Sem agendamento Banho & Tosa no day-board de hoje.');
    if (!preferred) return;

    let sessionId = preferred.session_id ?? null;
    if (!sessionId) {
      try {
        const opened = await apiJson<{ session: { id: string } }>(
          '/api/hub/grooming/sessions/open-from-appointment',
          {
            method: 'POST',
            token,
            body: {
              clinic_id: clinicId,
              hub_appointment_id: preferred.appointment_id,
              allow_duplicate_open: true,
            },
          },
        );
        sessionId = opened.session.id;
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) {
          test.skip(true, 'Pet já tem sessão grooming aberta em outro agendamento.');
          return;
        }
        throw e;
      }
    }
    expect(sessionId).toBeTruthy();

    const drawer = await apiJson<{
      requestable_services?: RequestableService[];
      extras?: DrawerExtra[];
    }>(`/api/hub/grooming/sessions/${encodeURIComponent(sessionId!)}/drawer?clinic_id=${encodeURIComponent(clinicId)}`, {
      token,
    });
    const already = new Set((drawer.extras ?? []).map((e) => e.hub_service_type_id));
    const pick = (drawer.requestable_services ?? []).find((s) => !already.has(s.id));
    test.skip(!pick, 'Sem serviço B&T requestable no catálogo para pedir.');
    if (!pick) return;

    await apiJson(`/api/hub/grooming/sessions/${encodeURIComponent(sessionId!)}/events`, {
      method: 'POST',
      token,
      body: {
        clinic_id: clinicId,
        event_type: 'extra_request',
        body: pick.name,
        payload: { name: pick.name, hub_service_type_id: pick.id },
      },
    });

    const handoff = await pollBoardExtra({
      token,
      clinicId,
      unitId,
      sessionId: sessionId!,
      serviceTypeId: pick.id,
    });
    const petOnBoard = handoff.pet?.name?.trim() || preferred.pet?.name || petName;

    const deskCreds = hubCstaffReceptionCredentials() ?? creds;
    await page.addInitScript((uid: string) => {
      try {
        localStorage.setItem('selected_unit_id', uid);
      } catch {
        /* ignore */
      }
    }, unitId);
    await loginAs(page, deskCreds.email, deskCreds.password);
    await page.goto('/hub/recepcao');
    await expect(page).toHaveURL(/\/hub\/recepcao(?:\?|$)/, { timeout: 20_000 });
    await page.evaluate((uid: string) => {
      localStorage.setItem('selected_unit_id', uid);
      window.dispatchEvent(new Event('petimi:hub-unit-storage-updated'));
    }, unitId);

    // Aguarda o board trazer o handoff (poll do desk é 30s; forçamos reload leve via busca).
    await expect
      .poll(
        async () => {
          const boardRes = await page.request.get(
            `${process.env.E2E_API_URL || process.env.VITE_API_URL || 'http://localhost:3000'}/api/hub/reception/board?clinic_id=${encodeURIComponent(clinicId)}&unit_id=${encodeURIComponent(unitId)}&date=${ymd}`,
            { headers: { Authorization: `Bearer ${token}` } },
          );
          if (!boardRes.ok()) return false;
          const body = (await boardRes.json()) as { items?: BoardItem[] };
          return (body.items ?? []).some(
            (i) => i.id === handoff.id && i.status === 'open' && i.kind === 'autorizar_extra',
          );
        },
        { timeout: 15_000 },
      )
      .toBe(true);

    await page.reload();
    await expect(page.getByRole('toolbar', { name: 'Indicadores do balcão' })).toBeVisible({
      timeout: 20_000,
    });
    await page.getByRole('button', { name: /Atenção/i }).click();
    const search = page.getByRole('searchbox', { name: 'Buscar pet ou tutor' });
    if (await search.isVisible().catch(() => false)) {
      await search.fill(petOnBoard);
    }

    const attention = page.getByRole('region', { name: /Atenção necessária/i });
    await expect(attention).toBeVisible({ timeout: 20_000 });
    const row = attention.getByRole('button', {
      name: new RegExp(
        `${petOnBoard.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*—\\s*(Autorizar )?Extra`,
        'i',
      ),
    });
    await expect(row.last()).toBeVisible({ timeout: 20_000 });
    await expect(attention).toContainText(pick.name);
    // Pedido do salão na faixa Atenção com CTA Autorizar (urgência operacional).
    const authorizeOnRow = row.last().getByRole('button', { name: /^Autorizar$/i });
    await expect(authorizeOnRow).toBeVisible();
    await authorizeOnRow.click();

    await expect
      .poll(
        async () => {
          const d = await apiJson<{ extras?: DrawerExtra[] }>(
            `/api/hub/grooming/sessions/${encodeURIComponent(sessionId!)}/drawer?clinic_id=${encodeURIComponent(clinicId)}`,
            { token },
          );
          return (d.extras ?? []).some((e) => e.hub_service_type_id === pick.id);
        },
        { timeout: 20_000 },
      )
      .toBe(true);

    // handoff id usado só para diagnóstico se falhar
    expect(handoff.id).toBeTruthy();
  });
});
