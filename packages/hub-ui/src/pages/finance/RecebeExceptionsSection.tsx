import React, { useCallback, useEffect, useState } from 'react';
import { getStoredClinicId, usePermissions } from '@petimi/web-core';
import { useAlert } from '../../components/AlertProvider';
import { hubRecebeApi, type HubRecebeException } from '../../api/hubRecebeApi';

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
                <strong>{ex.kind}</strong>
                <span className="hub-clientes__muted"> · {new Date(ex.created_at).toLocaleString('pt-BR')}</span>
              </div>
              {canResolve && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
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
