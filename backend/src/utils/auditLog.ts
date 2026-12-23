import { supabaseAdmin } from '../config/supabase';
import type { Request } from 'express';

interface AuditLogParams {
  user_id: string;
  clinic_id?: string;
  unit_id?: string;
  action: string;
  entity_type?: string;
  entity_id?: string;
  old_values?: any;
  new_values?: any;
  ip_address?: string;
  user_agent?: string;
}

export class AuditLogWriteError extends Error {
  readonly code = 'AUDIT_LOG_WRITE_FAILED';

  constructor(message: string) {
    super(message);
    this.name = 'AuditLogWriteError';
  }
}

/**
 * Escrita de auditoria somente no backend privilegiado.
 * clinic_id, unit_id e user_id devem vir do contexto já autorizado pelo caller.
 * Não usar client anon: a tabela não é acessível a PUBLIC/anon/authenticated.
 */
export const createAuditLog = async (params: AuditLogParams) => {
  const userId = String(params.user_id ?? '').trim();
  const action = String(params.action ?? '').trim();
  if (!userId || !action) {
    const err = new AuditLogWriteError('Auditoria exige user_id e action do contexto autenticado');
    console.error('Error creating audit log:', { code: err.code, action: action || null });
    throw err;
  }

  try {
    const { data, error } = await supabaseAdmin.from('audit_logs').insert([
      {
        user_id: userId,
        clinic_id: params.clinic_id ?? null,
        unit_id: params.unit_id ?? null,
        action,
        entity_type: params.entity_type,
        entity_id: params.entity_id,
        old_values: params.old_values,
        new_values: params.new_values,
        ip_address: params.ip_address,
        user_agent: params.user_agent,
      },
    ]);

    if (error) {
      console.error('Error creating audit log:', {
        code: 'AUDIT_LOG_WRITE_FAILED',
        action,
        clinic_id: params.clinic_id ?? null,
        message: error.message,
      });
      throw new AuditLogWriteError(error.message || 'Falha ao gravar auditoria');
    }

    return data;
  } catch (error) {
    if (error instanceof AuditLogWriteError) throw error;
    console.error('Unexpected error in createAuditLog:', {
      code: 'AUDIT_LOG_WRITE_FAILED',
      action,
      clinic_id: params.clinic_id ?? null,
    });
    throw new AuditLogWriteError((error as Error)?.message || 'Falha inesperada ao gravar auditoria');
  }
};

// Helper function to extract IP and user agent from request
export const extractRequestMetadata = (req: Request) => {
  const ip_address =
    (req.headers['x-forwarded-for'] as string)?.split(',')[0] ||
    req.socket.remoteAddress ||
    '';
  const user_agent = req.headers['user-agent'] || '';

  return { ip_address, user_agent };
};
