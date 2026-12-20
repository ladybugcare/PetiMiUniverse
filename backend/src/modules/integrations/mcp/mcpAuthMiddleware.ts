import type { Request, Response, NextFunction } from 'express';
import { verifyAccessToken } from '../oauth/oauthCrypto';
import {
  assertClinicUserActive,
  assertClinicUserUnit,
  defaultMcpScopes,
  isPetmiMcpEnabled,
} from '../oauth/connectionService';
import { publicApiBase } from '../oauth/oauthCrypto';
import type { ActionContext } from '../../hub/actions/types';

export type McpAuthedRequest = Request & {
  mcpContext?: ActionContext;
  mcpScopes?: string[];
};

export async function mcpAuthMiddleware(
  req: McpAuthedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (!isPetmiMcpEnabled()) {
    res.status(503).json({ error: 'PetMi MCP desabilitado' });
    return;
  }

  const auth = req.headers.authorization;
  if (!auth?.startsWith('Bearer ')) {
    res
      .status(401)
      .set(
        'WWW-Authenticate',
        `Bearer resource_metadata="${publicApiBase()}/.well-known/oauth-protected-resource", scope="${defaultMcpScopes().join(' ')}"`,
      )
      .json({ error: 'unauthorized' });
    return;
  }

  const token = auth.slice(7);
  const claims = verifyAccessToken(token);
  if (!claims) {
    res.status(401).json({ error: 'invalid_token' });
    return;
  }

  const { supabaseAdmin } = await import('../../../config/supabase');
  const { data: conn } = await supabaseAdmin
    .from('hub_assistant_connections')
    .select('id, status, clinic_id, unit_id, user_id')
    .eq('id', claims.connection_id)
    .maybeSingle();
  if (!conn || conn.status !== 'active') {
    res.status(401).json({ error: 'connection_revoked' });
    return;
  }
  if ((conn.user_id as string) !== claims.sub || (conn.clinic_id as string) !== claims.clinic_id) {
    res.status(401).json({ error: 'invalid_token' });
    return;
  }
  const unitId = (conn.unit_id as string) || '';
  if (!unitId) {
    res.status(401).json({ error: 'unit_required' });
    return;
  }
  const membership = await assertClinicUserActive(claims.sub, conn.clinic_id as string);
  if (!membership) {
    res.status(401).json({ error: 'user_inactive' });
    return;
  }
  const unitOk = await assertClinicUserUnit(claims.sub, conn.clinic_id as string, unitId);
  if (!unitOk) {
    res.status(403).json({ error: 'unit_forbidden' });
    return;
  }

  req.mcpContext = {
    userId: claims.sub,
    clinicId: conn.clinic_id as string,
    unitId,
    provider: 'chatgpt',
    correlationId: (req.headers['x-correlation-id'] as string) || null,
    enforceRbac: true,
    connectionId: conn.id as string,
  };
  req.mcpScopes = Array.isArray(claims.scopes) ? claims.scopes : [];
  next();
}
