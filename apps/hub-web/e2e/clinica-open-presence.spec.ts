import { expect, test, type Page } from '@playwright/test';
import { loginAs } from './helpers/auth';
import { hubCadminCredentials, hubCstaffClinicCredentials } from './helpers/env';

const OPEN_ENCOUNTER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0e11';

function clinicCreds() {
  return hubCstaffClinicCredentials() ?? hubCadminCredentials();
}

async function openCockpit(page: Page) {
  const creds = clinicCreds();
  test.skip(!creds, 'Credencial de clínica e2e não provisionada.');
  if (!creds) return false;
  await loginAs(page, creds.email, creds.password);
  await page.goto('/hub/clinica');
  await expect(page.getByRole('heading', { name: /Minha fila/i })).toBeVisible({ timeout: 30_000 });
  return true;
}

async function mockOpenPresence(page: Page, opts: { canComplete: boolean }) {
  await page.route('**/api/hub/encounters/open-presence**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        presence: {
          kind: 'encounter',
          id: OPEN_ENCOUNTER_ID,
          status: 'in_progress',
          hub_appointment_id: null,
          title: 'Atendimento aberto',
          started_at: '2026-12-18T10:00:00.000Z',
          linked_hospitalization_id: null,
          linked_surgery_id: null,
          can_complete: opts.canComplete,
          can_cancel: true,
          cancel_block_reason: null,
          complete_block_reason: opts.canComplete
            ? null
            : 'Para finalizar, registre a queixa principal ou o SOAP (anamnese, exame físico ou diagnóstico).',
        },
      }),
    });
  });
}

async function startPendingSlot(page: Page) {
  const pending = page.locator('.vet-cockpit-queue__item').filter({ hasText: /Tutor chegou/i }).first();
  const visible = await pending.isVisible({ timeout: 8_000 }).catch(() => false);
  test.skip(!visible, 'Nenhum slot clínico checked_in na fila para o smoke de conflito.');
  if (!visible) return false;
  await pending.click();
  await page.getByRole('button', { name: /^Iniciar consulta$/i }).click();
  await expect(page.getByRole('heading', { name: 'Pet já em atendimento' })).toBeVisible({ timeout: 15_000 });
  return true;
}

test.describe('conflito na fila — pet já em atendimento', () => {
  test('continuar o atendimento em aberto', async ({ page }) => {
    if (!(await openCockpit(page))) return;
    await mockOpenPresence(page, { canComplete: false });
    if (!(await startPendingSlot(page))) return;

    await page.getByTestId('hub-open-presence-continue').click();
    await expect(page).toHaveURL(new RegExp(`/hub/clinica/atendimentos/${OPEN_ENCOUNTER_ID}`), {
      timeout: 20_000,
    });
  });

  test('cancelar o atual e iniciar este', async ({ page }) => {
    if (!(await openCockpit(page))) return;
    await mockOpenPresence(page, { canComplete: false });
    let cancelled = false;
    await page.unroute('**/api/hub/encounters/open-presence**');
    await page.route('**/api/hub/encounters/open-presence**', async (route) => {
      if (cancelled) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ presence: null }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          presence: {
            kind: 'encounter',
            id: OPEN_ENCOUNTER_ID,
            status: 'in_progress',
            hub_appointment_id: null,
            title: 'Atendimento aberto',
            started_at: '2026-12-18T10:00:00.000Z',
            linked_hospitalization_id: null,
            linked_surgery_id: null,
            can_complete: false,
            can_cancel: true,
            cancel_block_reason: null,
            complete_block_reason:
              'Para finalizar, registre a queixa principal ou o SOAP (anamnese, exame físico ou diagnóstico).',
          },
        }),
      });
    });
    await page.route(`**/api/hub/encounters/${OPEN_ENCOUNTER_ID}**`, async (route) => {
      if (route.request().method() === 'PATCH') {
        cancelled = true;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ encounter: { id: OPEN_ENCOUNTER_ID, status: 'cancelled' } }),
        });
        return;
      }
      await route.continue();
    });
    if (!(await startPendingSlot(page))) return;

    await page.getByTestId('hub-open-presence-close').click();
    await page.getByTestId('hub-open-presence-cancel').click();
    await page.getByRole('button', { name: 'Cancelar o atual' }).click();
    await expect(page.getByRole('heading', { name: 'Iniciar atendimento' })).toBeVisible({ timeout: 15_000 });
  });

  test('finalizar bloqueado sem SOAP', async ({ page }) => {
    if (!(await openCockpit(page))) return;
    await mockOpenPresence(page, { canComplete: false });
    if (!(await startPendingSlot(page))) return;

    await page.getByTestId('hub-open-presence-close').click();
    await expect(page.getByTestId('hub-open-presence-complete')).toHaveCount(0);
    await expect(page.getByTestId('hub-open-presence-go-complete')).toBeVisible();
    await expect(page.getByText(/queixa principal ou o SOAP/i)).toBeVisible();
  });
});
