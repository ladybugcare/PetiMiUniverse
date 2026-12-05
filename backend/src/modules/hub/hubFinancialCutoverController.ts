import type { Request, Response } from 'express';
import { z } from 'zod';
import { checkPermission } from '../../middleware/authMiddleware.js';
import {
  isFinancialWritesPaused,
  setFinancialWritesPaused,
} from './hubFinancialWritePause.js';

/** GET /api/hub/ops/financial-writes — status da trava de cutover. */
export const getHubFinancialWritesStatus = async (req: Request, res: Response) => {
  try {
    const clinicId = String(req.query.clinic_id ?? '');
    const userId = req.user?.id;
    if (!clinicId || !userId) return res.status(400).json({ error: 'clinic_id obrigatório' });
    const allowed = await checkPermission(userId, clinicId, 'hub.financial.write');
    if (!allowed) return res.status(403).json({ error: 'Sem permissão' });
    const paused = await isFinancialWritesPaused();
    return res.json({
      paused,
      flag_key: 'financial_writes_paused',
      env_override: Boolean(
        ['1', 'true', 'on', 'yes'].includes(
          String(process.env.HUB_FINANCIAL_WRITES_PAUSED ?? '').trim().toLowerCase(),
        ),
      ),
    });
  } catch (e) {
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

const patchBodySchema = z
  .object({
    clinic_id: z.string().uuid(),
    paused: z.boolean(),
  })
  .strict();

/** PATCH /api/hub/ops/financial-writes — liga/desliga trava (CADMIN/financeiro). */
export const patchHubFinancialWritesStatus = async (req: Request, res: Response) => {
  try {
    const parsed = patchBodySchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Dados inválidos' });
    const { clinic_id, paused } = parsed.data;
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error: 'Não autenticado' });
    const allowed = await checkPermission(userId, clinic_id, 'hub.financial.write');
    if (!allowed) return res.status(403).json({ error: 'Sem permissão' });

    if (
      ['1', 'true', 'on', 'yes'].includes(
        String(process.env.HUB_FINANCIAL_WRITES_PAUSED ?? '').trim().toLowerCase(),
      )
    ) {
      return res.status(409).json({
        error:
          'HUB_FINANCIAL_WRITES_PAUSED está definido no ambiente — desligue a env para controlar via flag.',
        code: 'ENV_OVERRIDE_ACTIVE',
      });
    }

    await setFinancialWritesPaused({ paused, updatedBy: userId });
    return res.json({ paused, flag_key: 'financial_writes_paused' });
  } catch (e) {
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};
