import React, { useCallback, useEffect, useState } from 'react';
import { getStoredClinicId, usePermissions } from '@petimi/web-core';
import { useAlert } from '../../components/AlertProvider';
import { hubRecebeApi, type HubRecebeException } from '../../api/hubRecebeApi';

function exceptionCategory(ex: HubRecebeException) {
  if (ex.category) return ex.category;
  if (ex.kind === 'external_refund') return 'external_refund';
  if (ex.kind === 'nsu_collision') return 'nsu_collision';
  if (['allocation_failed', 'sync_failed', 'unallocated_funds', 'partial_allocation'].includes(ex.kind)) {
    return 'allocation_failure';
  }
  if (
    [
      'amount_mismatch',
      'method_mismatch',
      'installments_mismatch',
      'handle_mismatch',
      'document_mismatch',
      'nsu_mismatch',
      'aut_mismatch',
      'tap_warning',
      'tap_return_conflict',
      'stale_link_payment',
      'intent_already_completed',
      'needs_review',
    ].includes(ex.kind)
  ) {
    return 'financial_divergence';
  }
  return 'other';
}

function exceptionCategoryLabel(ex: HubRecebeException) {
  switch (exceptionCategory(ex)) {
    case 'allocation_failure':
      return 'Falha técnica de alocação';
    case 'financial_divergence':
      return 'Divergência financeira';
    case 'nsu_collision':
      return 'Colisão de NSU';
    case 'external_refund':
      return 'Estorno externo';
    default:
      return 'Pendência';
  }
}

function canRetryAllocation(ex: HubRecebeException) {
  const category = exceptionCategory(ex);
  return category === 'allocation_failure' || category === 'other';
}

/** Fila de divergências Petmi Recebe no Financeiro (sem módulo operacional novo). */
export const RecebeExceptionsSection: React.FC = () => {
  const clinicId = getStoredClinicId();
  const { hasPermission } = usePermissions();
  const { showError, showSuccess } = useAlert();
  const canRead = hasPermission('hub.recebe.read') || hasPermission('hub.recebe.resolve');
  const canResolve = hasPermission('hub.recebe.resolve');
  const [items, setItems] = useState<HubRecebeException[]>([]);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    if (!clinicId || !canRead) return;
    setLoading(true);
    try {
      const res = await hubRecebeApi.listExceptions(clinicId);
      setItems(res.exceptions || []);
    } catch {
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [clinicId, canRead]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!canRead) return null;
  if (!loading && items.length === 0) return null;

  return (
    <section className="hub-orcamento-novo__card" style={{ marginTop: 16 }}>
      <h2 className="hub-clientes__form-title">Pendências — pagamento online</h2>
      <p className="hub-servicos__margin-info">
        Valores confirmados no provedor que precisam de atenção (não some com “só fechar”).
      </p>
      {loading ? (
        <p className="hub-clientes__muted">Carregando…</p>
      ) : (
        <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 8 }}>
          {items.map((ex) => (
            <li
              key={ex.id}
              style={{
                border: '1px solid var(--hub-border, #e5e7eb)',
                borderRadius: 8,
                padding: 12,
              }}
            >
              <div>
                <strong>{exceptionCategoryLabel(ex)}</strong>
                <span className="hub-clientes__muted"> · {ex.kind}</span>
                <span className="hub-clientes__muted"> · {new Date(ex.created_at).toLocaleString('pt-BR')}</span>
              </div>
              {canResolve && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
                  {canRetryAllocation(ex) ? (
                  <button
                    type="button"
                    className="hub-btn hub-btn--secondary"
                    onClick={() => {
                      void (async () => {
                        try {
                          await hubRecebeApi.resolveException(ex.id, {
                            clinic_id: clinicId!,
                            action: 'allocate_now',
                          });
                          showSuccess('Alocação reexecutada');
                          await load();
                        } catch (e: unknown) {
                          showError((e as Error)?.message || 'Falha ao alocar');
                        }
                      })();
                    }}
                  >
                    Tentar alocar
                  </button>
                  ) : null}
                  {(ex.kind === 'external_refund' || ex.kind === 'stale_link_payment') && (
                    <button
                      type="button"
                      className="hub-btn hub-btn--ghost"
                      onClick={() => {
                        const notes = window.prompt(
                          'Descreva a evidência operacional do estorno/tratamento (obrigatório):',
                        );
                        if (!notes || notes.trim().length < 5) {
                          showError('Notas obrigatórias (≥5 caracteres)');
                          return;
                        }
                        void (async () => {
                          try {
                            await hubRecebeApi.resolveException(ex.id, {
                              clinic_id: clinicId!,
                              action: 'mark_external_refund_done',
                              notes: notes.trim(),
                            });
                            showSuccess('Exception resolvida com registro operacional');
                            await load();
                          } catch (e: unknown) {
                            showError((e as Error)?.message || 'Falha ao resolver');
                          }
                        })();
                      }}
                    >
                      Registrar estorno externo
                    </button>
                  )}
                  <button
                    type="button"
                    className="hub-btn hub-btn--ghost"
                    onClick={() => {
                      const payload = (ex.payload ?? {}) as Record<string, unknown>;
                      const suggestedGuardian =
                        typeof payload.guardian_id === 'string' ? (payload.guardian_id as string) : '';
                      const suggestedAmount = (() => {
                        const cents = Number(payload.amount_cents ?? payload.amount ?? 0);
                        if (!Number.isFinite(cents) || cents <= 0) return '';
                        // Heurística: se parecer centavos (inteiro > 1000), divide; senão usa como real.
                        return cents > 500 ? String(cents / 100) : String(cents);
                      })();
                      const guardianId = window.prompt(
                        'ID do tutor (UUID) para conceder crédito:',
                        suggestedGuardian,
                      );
                      if (!guardianId || guardianId.trim().length < 10) {
                        showError('guardian_id (UUID) obrigatório');
                        return;
                      }
                      const amountRaw = window.prompt(
                        'Valor do crédito em reais (ex: 120.50):',
                        suggestedAmount,
                      );
                      const amount = Number(String(amountRaw ?? '').replace(',', '.'));
                      if (!Number.isFinite(amount) || amount <= 0) {
                        showError('Valor inválido');
                        return;
                      }
                      const notes = window.prompt(
                        'Observação (motivo do crédito) — obrigatório (≥5 caracteres):',
                      );
                      if (!notes || notes.trim().length < 5) {
                        showError('Notas obrigatórias (≥5 caracteres)');
                        return;
                      }
                      if (
                        !window.confirm(
                          `Conceder R$ ${amount.toFixed(2)} de crédito ao tutor ${guardianId.trim()}? Esta ação não pode ser desfeita automaticamente.`,
                        )
                      ) {
                        return;
                      }
                      void (async () => {
                        try {
                          await hubRecebeApi.resolveException(ex.id, {
                            clinic_id: clinicId!,
                            action: 'grant_customer_credit',
                            guardian_id: guardianId.trim(),
                            credit_amount: amount,
                            notes: notes.trim(),
                          });
                          showSuccess('Crédito concedido ao tutor');
                          await load();
                        } catch (e: unknown) {
                          showError((e as Error)?.message || 'Falha ao conceder crédito');
                        }
                      })();
                    }}
                  >
                    Conceder crédito ao tutor
                  </button>
                  <button
                    type="button"
                    className="hub-btn hub-btn--ghost"
                    onClick={() => {
                      const notes = window.prompt(
                        'Confirme o estorno externo e descreva evidência (obrigatório ≥5):',
                      );
                      if (!notes || notes.trim().length < 5) {
                        showError('Notas obrigatórias (≥5 caracteres)');
                        return;
                      }
                      if (
                        !window.confirm(
                          'Dar baixa (write-off) após reembolso externo? Esta ação registra a resolução da divergência.',
                        )
                      ) {
                        return;
                      }
                      void (async () => {
                        try {
                          await hubRecebeApi.resolveException(ex.id, {
                            clinic_id: clinicId!,
                            action: 'writeoff_after_refund',
                            notes: notes.trim(),
                          });
                          showSuccess('Baixa registrada');
                          await load();
                        } catch (e: unknown) {
                          showError((e as Error)?.message || 'Falha ao dar baixa');
                        }
                      })();
                    }}
                  >
                    Dar baixa após reembolso
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
};

export default RecebeExceptionsSection;
