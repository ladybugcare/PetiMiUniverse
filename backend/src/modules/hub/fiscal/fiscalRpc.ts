/**
 * Acesso às RPCs fiscais (SECURITY DEFINER, service_role). O orquestrador recebe a
 * função `rpc` por injeção: em produção via PostgREST; nos testes de integração via
 * conexão PostgreSQL direta, exercitando as mesmas funções do banco.
 */

import { supabaseAdmin } from '../../../config/supabase';
import { FiscalBlockedError } from './fiscalBlock';

export type FiscalRpc = <T = unknown>(fn: string, args: Record<string, unknown>) => Promise<T>;

export const supabaseFiscalRpc: FiscalRpc = async <T>(fn: string, args: Record<string, unknown>) => {
  const { data, error } = await supabaseAdmin.rpc(fn, args);
  if (error) throw fiscalRpcError(error.message);
  return data as T;
};

const RPC_GUIDANCE: Record<string, { status: number; message: string; actions: string[] }> = {
  FISCAL_UNIT_WITHOUT_EMITTER: {
    status: 422,
    message: 'A unidade não tem emitente fiscal vigente.',
    actions: ['Em Configurações fiscais, vincule um emitente a esta unidade.'],
  },
  FISCAL_EMITTER_CONFIG_NOT_APPROVED: {
    status: 422,
    message: 'A configuração tributária do emitente não está aprovada.',
    actions: ['Revise e aprove a configuração tributária do emitente (homologação).'],
  },
  FISCAL_REQUEST_KEY_REUSED: {
    status: 409,
    message: 'Esta chave de pedido já foi usada com outro conteúdo.',
    actions: ['Gere um novo pedido de emissão; não reaproveite a chave de outro pedido.'],
  },
  FISCAL_MODEL_LIVE_BLOCKED: {
    status: 409,
    message: 'NFC-e live permanece bloqueada.',
    actions: ['Use a simulação para NFC-e.'],
  },
  FISCAL_SUBSTITUTION_ORIGINAL_NOT_AUTHORIZED: {
    status: 409,
    message: 'Só é possível substituir NFS-e autorizada.',
    actions: ['Confira o status do documento original.'],
  },
  FISCAL_SUBSTITUTION_EMITTER_MISMATCH: {
    status: 409,
    message: 'O documento original é de outro emitente.',
    actions: ['A substituição precisa ser feita pelo mesmo emitente do original.'],
  },
  FISCAL_SUBSTITUTION_UNIT_MISMATCH: {
    status: 404,
    message: 'Documento não encontrado nesta unidade.',
    actions: ['Selecione a unidade do documento original.'],
  },
  FISCAL_SUBSTITUTION_REASON_INVALID: {
    status: 400,
    message: 'Motivo de substituição inválido.',
    actions: ['Informe o código do motivo (01 a 05 ou 99) e, para 99, a descrição (15 a 255 caracteres).'],
  },
  FISCAL_EVENT_INVALID_TRANSITION: {
    status: 409,
    message: 'O status atual do documento não aceita este evento.',
    actions: ['Atualize o documento e confira o status antes de repetir.'],
  },
  FISCAL_EVENT_XML_DIVERGENT: {
    status: 409,
    message: 'Já existe evento registrado com XML diferente.',
    actions: ['Não sobrescreva evidências; investigue o documento com o time fiscal.'],
  },
  FISCAL_FILTER_INVALID: {
    status: 400,
    message: 'Filtro de documentos inválido.',
    actions: ['Revise situação, modelo, emitente e período (AAAA-MM-DD, início até fim).'],
  },
  FISCAL_SIGNED_DPS_DIVERGENT: {
    status: 409,
    message: 'O documento já tem DPS assinada diferente.',
    actions: ['Use a retomada do documento; a identidade fiscal não pode ser trocada.'],
  },
};

export function fiscalRpcError(message: string): Error {
  const code = /^(FISCAL_[A-Z0-9_]+)/.exec(message)?.[1];
  if (code && RPC_GUIDANCE[code]) {
    const g = RPC_GUIDANCE[code];
    return new FiscalBlockedError(code, g.message, g.actions, g.status);
  }
  if (code) {
    return new FiscalBlockedError(code, message, ['Revise os dados e tente novamente.'], 422);
  }
  if (/uniq_fiscal_documents_one_substitute/.test(message)) {
    return new FiscalBlockedError(
      'FISCAL_SUBSTITUTION_ALREADY_EXISTS',
      'Já existe substituição em andamento ou autorizada para este documento.',
      ['Acompanhe a substituição existente na listagem de documentos.'],
      409,
    );
  }
  return new Error(message);
}
