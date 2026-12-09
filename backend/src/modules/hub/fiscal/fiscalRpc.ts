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
  FISCAL_UNIT_HAS_IN_FLIGHT_DOCUMENTS: {
    status: 409,
    message: 'A unidade tem emissões em andamento com o emitente atual.',
    actions: ['Conclua ou recupere as emissões pendentes antes de trocar o emitente.'],
  },
  FISCAL_EMITTER_NOT_IN_CLINIC: {
    status: 404,
    message: 'Emitente não encontrado nesta clínica.',
    actions: ['Selecione um emitente cadastrado na clínica.'],
  },
  FISCAL_UNIT_NOT_IN_CLINIC: {
    status: 404,
    message: 'Unidade não encontrada nesta clínica.',
    actions: ['Selecione uma unidade da clínica.'],
  },
  FISCAL_BATCH_TOO_LARGE: {
    status: 413,
    message: 'Lote acima de 500 itens.',
    actions: ['Divida a associação em lotes menores.'],
  },
  FISCAL_TAX_PROFILE_FUTURE_VERSION_PENDING: {
    status: 409,
    message: 'Já existe versão liberada com vigência futura para este perfil.',
    actions: ['Aguarde o início da vigência agendada ou registre a nova versão depois dela.'],
  },
  FISCAL_TAX_PROFILE_VERSION_NOT_DRAFT: {
    status: 409,
    message: 'Somente versões em rascunho podem ser liberadas.',
    actions: ['Crie uma nova versão para alterar os códigos.'],
  },
  FISCAL_EMITTER_REGIME_CONFIG_MISMATCH: {
    status: 422,
    message: 'O regime tributário do emitente mudou e não corresponde mais à configuração aprovada.',
    actions: ['Crie e aprove uma nova configuração tributária compatível com o regime atual do emitente.'],
  },
  FISCAL_CONFIG_NOT_DRAFT: {
    status: 409,
    message: 'Somente configurações em rascunho podem ser aprovadas.',
    actions: ['Crie uma nova versão para alterar a configuração.'],
  },
  FISCAL_CONFIG_NOT_FOUND: {
    status: 404,
    message: 'Configuração não encontrada nesta clínica.',
    actions: ['Atualize a página e selecione uma configuração do emitente.'],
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
    const detail = message.slice(code.length).replace(/^:\s*/, '').trim() || message;
    return new FiscalBlockedError(code, detail, ['Revise os dados e tente novamente.'], 422);
  }
  if (/violates foreign key constraint "fiscal_catalog_links_/.test(message)) {
    return new FiscalBlockedError(
      'FISCAL_CATALOG_TARGET_NOT_FOUND',
      'Serviço, produto ou grupo não encontrado nesta clínica.',
      ['Atualize a lista e selecione itens do catálogo da clínica.'],
      404,
    );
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
