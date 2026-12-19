import React, { useEffect, useState } from 'react';
import { AlertCircle, ArrowRight, CheckCircle, Coins, X } from 'lucide-react';
import type { HubCashSession, HubCashSessionSummary, HubFinanceDayBoardItem } from '../../api/hubFinancialApi';
import { hubFinancialApi } from '../../api/hubFinancialApi';
import { HubLoading } from '../../components/HubLoading';
import { enviarPendentesAoFinanceiro, contarComandasAbertasEditaveis } from './caixaHandoffUtils';
import { CaixaShiftBreakdown } from './CaixaShiftBreakdown';
import { sumDayBoardPendingAmount, sumOpenComandasPendingAmount } from './hubCaixaSessionHistory';
import {
  canHandoffCarryoverComanda,
  resolveCaixaCarryoverConferenceKind,
} from './hubComandaEditUtils';
import { hubComandaApi } from '../../api/hubComandaApi';
import { ymdSaoPaulo } from '../../utils/ymdSaoPaulo';
import { isApiTimeoutError } from './batchChargeReconcile';

function formatBrl(n: number): string {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(n);
}

function round2(n: number): number {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

type Step = 'resumo' | 'pendencias' | 'gaveta';

export type EncerrarTurnoDrawerProps = {
  open: boolean;
  onClose: () => void;
  clinicId: string;
  cashSession: HubCashSession;
  cashSummary: HubCashSessionSummary | null;
  openComandas: Array<Record<string, unknown>>;
  dayBoardItems: HubFinanceDayBoardItem[];
  expectedBalance: number;
  methodsTotal: number;
  /** True enquanto o resumo da sessão ainda está sendo carregado/atualizado. */
  dataLoading?: boolean;
  onClosed: (result?: { handoffErrors?: string[] }) => void;
};

export const EncerrarTurnoDrawer: React.FC<EncerrarTurnoDrawerProps> = ({
  open,
  onClose,
  clinicId,
  cashSession,
  cashSummary,
  openComandas,
  dayBoardItems,
  expectedBalance,
  methodsTotal,
  dataLoading = false,
  onClosed,
}) => {
  const [step, setStep] = useState<Step>('resumo');
  const [closeBal, setCloseBal] = useState('');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [handoffDone, setHandoffDone] = useState(false);
  /** Erros de handoff não-skippáveis — aviso persistente; não bloqueiam o fechamento da gaveta. */
  const [handoffErrors, setHandoffErrors] = useState<string[]>([]);
  const [escalated, setEscalated] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, busy, onClose]);

  useEffect(() => {
    if (!open) {
      setStep('resumo');
      setCloseBal('');
      setErrorMsg(null);
      setHandoffDone(false);
      setHandoffErrors([]);
      setEscalated(false);
      setBusy(false);
    }
  }, [open]);

  if (!open) return null;

  const dayBoardComandaIds = new Set(
    dayBoardItems.map((item) => item.billing.comanda_id).filter(Boolean).map(String),
  );
  const dayPendingTotal = round2(
    sumDayBoardPendingAmount(dayBoardItems) +
      sumOpenComandasPendingAmount(openComandas, dayBoardComandaIds),
  );
  const openComandasCount = contarComandasAbertasEditaveis(openComandas);
  // Prontas = elegíveis a handoff (operacional ok + sem bloqueio de executor + saldo).
  const readyComandas = openComandas.filter((c) => canHandoffCarryoverComanda(c));
  const editableOpen = openComandas.filter((c) => {
    const scopes = c.edit_scopes as { caixa?: boolean } | undefined;
    if (scopes) return Boolean(scopes.caixa);
    return String(c.status ?? '') === 'aberta' && !c.finance_handoff_at;
  });
  const readyIds = new Set(readyComandas.map((c) => String(c.id)));
  const conferenceComandas = editableOpen.filter((c) => !readyIds.has(String(c.id)));
  const executorPendingCount = conferenceComandas.filter(
    (c) => resolveCaixaCarryoverConferenceKind(c) === 'needs_executor',
  ).length;
  const conferenceBlockCount = conferenceComandas.filter((c) => {
    const kind = resolveCaixaCarryoverConferenceKind(c);
    return kind === 'operational_incomplete' || kind === 'origin_cancelled';
  }).length;
  const readyCount = readyComandas.length;
  const conferenceCount = conferenceComandas.length;
  const pendingBillingCount =
    openComandasCount +
    dayBoardItems.filter((i) => !i.billing.finance_handoff_at && i.billing.receivable_status !== 'paid').length;

  const closeInformedNum = (() => {
    const t = String(closeBal).trim();
    if (!t) return null;
    const v = Number(t.replace(',', '.'));
    return Number.isNaN(v) ? null : v;
  })();
  const diffPreview =
    closeInformedNum != null
      ? Math.round((closeInformedNum - expectedBalance + Number.EPSILON) * 100) / 100
      : null;

  const unitId = String(cashSession.unit_id ?? '');
  const shiftReceived =
    cashSummary?.summary?.shift_received_total != null
      ? Number(cashSummary.summary.shift_received_total)
      : methodsTotal;

  const handleHandoffReady = async () => {
    if (!unitId) {
      setErrorMsg('Unidade da sessão de caixa não encontrada.');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      if (readyCount === 0) {
        setHandoffDone(true);
        setStep('gaveta');
        return;
      }
      // Só as prontas — incompletas ficam em conferência sem travar o turno.
      const res = await hubComandaApi.checkoutBulk({
        clinic_id: clinicId,
        unit_id: unitId,
        comanda_ids: readyComandas.map((c) => String(c.id)),
        action: 'leave_pending',
        due_date: ymdSaoPaulo(),
      });
      const failed = (res.results ?? []).filter((r) => r.error);
      if (failed.length > 0) {
        setHandoffErrors(failed.map((r) => r.error!).filter(Boolean));
        setHandoffDone(false);
        return;
      }
      setHandoffErrors([]);
      setHandoffDone(true);
      setStep('gaveta');
    } catch (e) {
      try {
        const result = await enviarPendentesAoFinanceiro(clinicId, unitId);
        if (!result.success) {
          setHandoffErrors(result.errors);
          setHandoffDone(false);
          return;
        }
        setHandoffErrors([]);
        setHandoffDone(true);
        setStep('gaveta');
      } catch (err) {
        setErrorMsg((err as Error)?.message || (e as Error)?.message || 'Erro ao enviar pendentes.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleEscalate = async () => {
    if (!unitId) {
      setErrorMsg('Unidade da sessão de caixa não encontrada.');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      await hubFinancialApi.escalateConference({
        clinic_id: clinicId,
        unit_id: unitId,
        pending_count: conferenceCount || openComandasCount,
        note: (() => {
          const parts: string[] = [];
          if (conferenceBlockCount > 0) {
            parts.push(
              `${conferenceBlockCount} comanda(s) em conferência (operação incompleta ou cancelamento).`,
            );
          }
          if (executorPendingCount > 0) {
            parts.push(
              `${executorPendingCount} comanda(s) sem executor — o envio ao financeiro espera quem executou o serviço.`,
            );
          }
          return parts.join(' ') || 'Pendências de caixa para conferência.';
        })(),
        cash_session_id: cashSession.id,
      });
      setEscalated(true);
    } catch (e) {
      setErrorMsg((e as Error)?.message || 'Erro ao escalar ao gestor.');
    } finally {
      setBusy(false);
    }
  };

  const handleClose = async () => {
    const v = closeInformedNum;
    if (v == null || v < 0) {
      setErrorMsg('Informe o saldo de fechamento.');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      // Handoff único no servidor (closeCashSession, abortOnHandoffErrors: false).
      const closed = await hubFinancialApi.closeCashSession(
        cashSession.id,
        {
          clinic_id: clinicId,
          closing_balance: v,
        },
        { openComandaCount: openComandas.length },
      );
      const apiErrors = (closed.auto_handoff_errors ?? []).filter(Boolean);
      const merged =
        apiErrors.length > 0
          ? Array.from(new Set([...handoffErrors, ...apiErrors]))
          : handoffErrors;
      onClosed(merged.length > 0 ? { handoffErrors: merged } : undefined);
    } catch (e) {
      // Retry depois que o servidor já fechou (ex.: request anterior atrasada).
      const status = Number((e as { status?: number })?.status);
      const msg = String((e as Error)?.message ?? '');
      if (status === 409 || /caixa já fechado/i.test(msg)) {
        onClosed(handoffErrors.length > 0 ? { handoffErrors } : undefined);
        return;
      }
      // Timeout do cliente: o servidor pode ter fechado depois do abort.
      if (isApiTimeoutError(e)) {
        try {
          const open = await hubFinancialApi.getCashSessionOpen(clinicId, cashSession.unit_id);
          if (!open.cash_session || open.cash_session.id !== cashSession.id) {
            onClosed({
              handoffErrors: [
                ...handoffErrors,
                'O fechamento demorou no servidor; a gaveta já aparece fechada. Confira comandas ainda abertas no próximo turno.',
              ],
            });
            return;
          }
        } catch {
          // segue para mensagem de timeout
        }
      }
      setErrorMsg(msg || 'Erro ao fechar caixa.');
    } finally {
      setBusy(false);
    }
  };

  const handoffPendingAlert =
    handoffErrors.length > 0 ? (
      <div
        role="alert"
        style={{
          marginBottom: 16,
          padding: '12px 14px',
          borderRadius: 10,
          background: '#fff7ed',
          border: '1px solid #fdba74',
          color: '#9a3412',
          fontSize: 13,
          lineHeight: 1.45,
        }}
      >
        <div style={{ fontWeight: 700, marginBottom: 6 }}>
          <AlertCircle size={14} style={{ marginRight: 6, verticalAlign: 'middle' }} aria-hidden />
          {handoffErrors.length} comanda(s) ficaram em conferência
        </div>
        <p style={{ margin: '0 0 8px', color: '#7c2d12' }}>
          A gaveta pode fechar. Essas comandas seguem no Caixa para amanhã ou para o gestor —
          não impedem o fechamento.
        </p>
        <ul style={{ margin: 0, paddingLeft: 18, whiteSpace: 'pre-line' }}>
          {handoffErrors.slice(0, 8).map((err) => (
            <li key={err}>{err}</li>
          ))}
          {handoffErrors.length > 8 ? (
            <li>…e mais {handoffErrors.length - 8}</li>
          ) : null}
        </ul>
      </div>
    ) : null;

  const stepLabel = { resumo: '1', pendencias: '2', gaveta: '3' }[step];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="encerrar-turno-title"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1000,
        display: 'flex',
        alignItems: 'flex-end',
        justifyContent: 'center',
        background: 'rgba(0,0,0,0.45)',
      }}
    >
      <div
        style={{
          background: '#fff',
          borderRadius: '20px 20px 0 0',
          padding: '28px 32px 36px',
          maxWidth: 520,
          width: '100%',
          maxHeight: '90vh',
          overflowY: 'auto',
          boxShadow: '0 -8px 32px rgba(0,0,0,0.14)',
        }}
      >
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20 }}>
          <div>
            <div style={{ fontSize: 12, color: '#999', marginBottom: 2 }}>
              Passo {stepLabel} de 3
            </div>
            <h2
              id="encerrar-turno-title"
              style={{ margin: 0, fontSize: 18, fontWeight: 700, color: '#1a1a1a' }}
            >
              {step === 'resumo' && 'Resumo da sessão'}
              {step === 'pendencias' && 'Pendências a resolver'}
              {step === 'gaveta' && 'Fechar o caixa'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar"
            style={{
              border: 'none',
              background: 'none',
              cursor: 'pointer',
              color: '#888',
              padding: 4,
            }}
          >
            <X size={20} />
          </button>
        </div>

        {/* Progress bar */}
        <div
          style={{
            display: 'flex',
            gap: 4,
            marginBottom: 24,
          }}
        >
          {(['resumo', 'pendencias', 'gaveta'] as Step[]).map((s) => (
            <div
              key={s}
              style={{
                flex: 1,
                height: 4,
                borderRadius: 2,
                background:
                  s === step
                    ? '#f0642f'
                    : ['gaveta'].includes(step) && s === 'pendencias'
                      ? '#f0642f'
                      : step === 'gaveta' && s === 'resumo'
                        ? '#f0642f'
                        : step === 'pendencias' && s === 'resumo'
                          ? '#f0642f'
                          : '#e5e5e5',
              }}
            />
          ))}
        </div>

        {errorMsg && (
          <div
            role="alert"
            style={{
              marginBottom: 16,
              padding: '10px 14px',
              borderRadius: 10,
              background: '#fef2f2',
              border: '1px solid #fecaca',
              color: '#dc2626',
              fontSize: 13,
              whiteSpace: 'pre-line',
            }}
          >
            <AlertCircle size={14} style={{ marginRight: 6, verticalAlign: 'middle' }} aria-hidden />
            {errorMsg}
          </div>
        )}

        {(step === 'pendencias' || step === 'gaveta') && handoffPendingAlert}

        {/* ── Passo 1: Resumo ── */}
        {step === 'resumo' && (
          <>
            {dataLoading ? (
              <div
                style={{ marginBottom: 28 }}
                aria-busy="true"
                aria-live="polite"
              >
                <HubLoading variant="block" label="Carregando resumo da sessão…" />
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 16 }}>
                  {['Total recebido', 'A receber no dia', 'Comandas abertas', 'Saldo esperado da gaveta'].map(
                    (label) => (
                      <div
                        key={label}
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          padding: '10px 14px',
                          borderRadius: 10,
                          background: '#fafafa',
                          border: '1px solid #e5e5e5',
                        }}
                      >
                        <span style={{ fontSize: 13, color: '#555' }}>{label}</span>
                        <strong style={{ fontSize: 14, color: '#bbb' }}>—</strong>
                      </div>
                    ),
                  )}
                </div>
              </div>
            ) : (
              <>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: 16 }}>
                  {[
                    {
                      label: 'Total recebido no turno',
                      value: formatBrl(shiftReceived),
                      tone: 'green',
                    },
                    {
                      label: 'A receber no dia',
                      value: formatBrl(dayPendingTotal),
                      tone: dayPendingTotal > 0 ? 'amber' : 'green',
                    },
                    {
                      label: 'Comandas abertas',
                      value: openComandasCount > 0 ? `${openComandasCount} em aberto` : 'Nenhuma',
                      tone: openComandasCount > 0 ? 'amber' : 'green',
                    },
                    {
                      label: 'Saldo esperado da gaveta',
                      value: formatBrl(expectedBalance),
                      tone: 'neutral',
                    },
                  ].map(({ label, value, tone }) => (
                    <div
                      key={label}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        padding: '10px 14px',
                        borderRadius: 10,
                        background: tone === 'green' ? '#f0fdf4' : tone === 'amber' ? '#fffbeb' : '#fafafa',
                        border: `1px solid ${tone === 'green' ? '#bbf7d0' : tone === 'amber' ? '#fde68a' : '#e5e5e5'}`,
                      }}
                    >
                      <span style={{ fontSize: 13, color: '#555' }}>{label}</span>
                      <strong
                        style={{
                          fontSize: 14,
                          color: tone === 'green' ? '#065f46' : tone === 'amber' ? '#92400e' : '#1a1a1a',
                        }}
                      >
                        {value}
                      </strong>
                    </div>
                  ))}
                </div>
                <div
                  style={{
                    marginBottom: 28,
                    padding: '12px 14px',
                    borderRadius: 12,
                    border: '1px solid #e5e5e5',
                    background: '#fafafa',
                  }}
                >
                  <p style={{ margin: '0 0 12px', fontSize: 12, color: '#888' }}>
                    Recebimentos da unidade desde a abertura do turno (inclui Pix e cartão).
                  </p>
                  <CaixaShiftBreakdown summary={cashSummary?.summary} />
                </div>
              </>
            )}
            <button
              type="button"
              onClick={() => setStep('pendencias')}
              disabled={dataLoading}
              aria-disabled={dataLoading}
              style={{
                width: '100%',
                padding: '12px 16px',
                borderRadius: 12,
                border: 'none',
                background: dataLoading ? '#ccc' : '#f0642f',
                color: '#fff',
                fontWeight: 700,
                fontSize: 14,
                cursor: dataLoading ? 'not-allowed' : 'pointer',
                opacity: dataLoading ? 0.7 : 1,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 8,
              }}
            >
              {dataLoading ? 'Aguardando dados…' : (
                <>
                  Próximo <ArrowRight size={16} />
                </>
              )}
            </button>
          </>
        )}

        {/* ── Passo 2: Pendências (duas filas) ── */}
        {step === 'pendencias' && (
          <>
            {openComandasCount === 0 && pendingBillingCount === 0 ? (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  padding: '14px 16px',
                  borderRadius: 10,
                  background: '#f0fdf4',
                  border: '1px solid #bbf7d0',
                  marginBottom: 24,
                  color: '#065f46',
                  fontSize: 14,
                  fontWeight: 600,
                }}
              >
                <CheckCircle size={18} aria-hidden />
                Nenhuma pendência — ótimo trabalho!
              </div>
            ) : (
              <div style={{ marginBottom: 20 }}>
                {readyCount > 0 && (
                  <div
                    style={{
                      padding: '12px 16px',
                      borderRadius: 10,
                      background: '#f0fdf4',
                      border: '1px solid #bbf7d0',
                      marginBottom: 12,
                    }}
                  >
                    <div style={{ fontSize: 13, fontWeight: 600, color: '#065f46', marginBottom: 4 }}>
                      <Coins size={14} style={{ marginRight: 6, verticalAlign: 'middle' }} aria-hidden />
                      {readyCount} pronta(s) para o financeiro
                    </div>
                    <p style={{ margin: 0, fontSize: 13, color: '#14532d', lineHeight: 1.5 }}>
                      Podem ir agora como cobrança pendente (on-account).
                    </p>
                  </div>
                )}
                {conferenceBlockCount > 0 && (
                  <div
                    style={{
                      padding: '12px 16px',
                      borderRadius: 10,
                      background: '#fffbeb',
                      border: '1px solid #fde68a',
                      marginBottom: 12,
                    }}
                  >
                    <div style={{ fontSize: 13, fontWeight: 600, color: '#92400e', marginBottom: 4 }}>
                      <AlertCircle size={14} style={{ marginRight: 6, verticalAlign: 'middle' }} aria-hidden />
                      {conferenceBlockCount} em conferência
                    </div>
                    <p style={{ margin: 0, fontSize: 13, color: '#78350f', lineHeight: 1.5 }}>
                      Operação incompleta ou atendimento cancelado — ficam no Caixa. Não travam o
                      fechamento da gaveta; escale ao gestor se precisar.
                    </p>
                  </div>
                )}
                {executorPendingCount > 0 && (
                  <div
                    style={{
                      padding: '12px 16px',
                      borderRadius: 10,
                      background: '#fff7ed',
                      border: '1px solid #fdba74',
                      marginBottom: 12,
                    }}
                  >
                    <div style={{ fontSize: 13, fontWeight: 600, color: '#9a3412', marginBottom: 4 }}>
                      <AlertCircle size={14} style={{ marginRight: 6, verticalAlign: 'middle' }} aria-hidden />
                      {executorPendingCount} sem executor
                    </div>
                    <p style={{ margin: 0, fontSize: 13, color: '#7c2d12', lineHeight: 1.5 }}>
                      Dá para cobrar agora. O envio ao financeiro espera quem executou o serviço.
                      A gaveta pode fechar; essas comandas seguem no Caixa.
                    </p>
                  </div>
                )}
                {readyCount === 0 && conferenceCount === 0 && openComandasCount > 0 && (
                  <div
                    style={{
                      padding: '12px 16px',
                      borderRadius: 10,
                      background: '#fffbeb',
                      border: '1px solid #fde68a',
                      marginBottom: 12,
                    }}
                  >
                    <div style={{ fontSize: 13, fontWeight: 600, color: '#92400e', marginBottom: 4 }}>
                      <Coins size={14} style={{ marginRight: 6, verticalAlign: 'middle' }} aria-hidden />
                      {openComandasCount} comanda(s) abertas
                    </div>
                    <p style={{ margin: 0, fontSize: 13, color: '#78350f', lineHeight: 1.5 }}>
                      Serão enviadas as que estiverem prontas; o restante fica em conferência.
                    </p>
                  </div>
                )}
                {dayPendingTotal > 0 && (
                  <div
                    style={{
                      padding: '12px 16px',
                      borderRadius: 10,
                      background: '#fafafa',
                      border: '1px solid #e5e5e5',
                    }}
                  >
                    <div style={{ fontSize: 13, fontWeight: 600, color: '#555', marginBottom: 4 }}>
                      {formatBrl(dayPendingTotal)} a receber no painel do dia
                    </div>
                    <p style={{ margin: 0, fontSize: 13, color: '#777', lineHeight: 1.5 }}>
                      Atendimentos sem comanda continuam no Caixa até alguém abrir a comanda.
                    </p>
                  </div>
                )}
              </div>
            )}

            {handoffDone ? (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  color: '#065f46',
                  fontWeight: 600,
                  fontSize: 14,
                  marginBottom: 20,
                }}
              >
                <CheckCircle size={16} aria-hidden />
                Prontas enviadas ao financeiro.
              </div>
            ) : readyCount > 0 || openComandasCount > 0 ? (
              <button
                type="button"
                onClick={() => void handleHandoffReady()}
                disabled={busy}
                style={{
                  width: '100%',
                  padding: '11px 16px',
                  borderRadius: 12,
                  border: '1px solid #fcd34d',
                  background: '#fffbeb',
                  color: '#92400e',
                  fontWeight: 700,
                  fontSize: 14,
                  cursor: busy ? 'not-allowed' : 'pointer',
                  opacity: busy ? 0.6 : 1,
                  marginBottom: 10,
                }}
              >
                {busy
                  ? 'Enviando prontas…'
                  : handoffErrors.length > 0
                    ? 'Tentar enviar prontas de novo'
                    : readyCount > 0
                      ? `Enviar ${readyCount} pronta(s) ao financeiro`
                      : 'Enviar pendentes ao financeiro'}
              </button>
            ) : null}

            {(conferenceCount > 0 || handoffErrors.length > 0) && !escalated ? (
              <button
                type="button"
                onClick={() => void handleEscalate()}
                disabled={busy}
                style={{
                  width: '100%',
                  padding: '11px 16px',
                  borderRadius: 12,
                  border: '1px solid #d1d5db',
                  background: '#fff',
                  color: '#374151',
                  fontWeight: 600,
                  fontSize: 14,
                  cursor: busy ? 'not-allowed' : 'pointer',
                  opacity: busy ? 0.6 : 1,
                  marginBottom: 10,
                }}
              >
                Escalar conferência ao gestor
              </button>
            ) : null}
            {escalated ? (
              <div
                style={{
                  marginBottom: 12,
                  fontSize: 13,
                  color: '#065f46',
                  fontWeight: 600,
                }}
              >
                <CheckCircle size={14} style={{ marginRight: 6, verticalAlign: 'middle' }} aria-hidden />
                Gestor avisado da conferência.
              </div>
            ) : null}

            <button
              type="button"
              onClick={() => setStep('gaveta')}
              disabled={busy}
              style={{
                width: '100%',
                padding: '12px 16px',
                borderRadius: 12,
                border: 'none',
                background: '#f0642f',
                color: '#fff',
                fontWeight: 700,
                fontSize: 14,
                cursor: busy ? 'not-allowed' : 'pointer',
                opacity: busy ? 0.6 : 1,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 8,
              }}
            >
              {conferenceCount > 0 || handoffErrors.length > 0 ? (
                <>Fechar gaveta mesmo assim <ArrowRight size={16} /></>
              ) : (
                <>Próximo <ArrowRight size={16} /></>
              )}
            </button>
          </>
        )}

        {/* ── Passo 3: Gaveta / Fechamento ── */}
        {step === 'gaveta' && (
          <>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: 24 }}>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  padding: '10px 14px',
                  borderRadius: 10,
                  background: '#fafafa',
                  border: '1px solid #e5e5e5',
                }}
              >
                <span style={{ fontSize: 13, color: '#555' }}>Saldo esperado</span>
                <strong style={{ fontSize: 14 }}>{formatBrl(expectedBalance)}</strong>
              </div>

              <div>
                <label
                  htmlFor="encerrar-close-bal"
                  style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#333', marginBottom: 6 }}
                >
                  Saldo contado na gaveta
                </label>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    border: '1px solid #d1d5db',
                    borderRadius: 10,
                    overflow: 'hidden',
                    background: '#fff',
                  }}
                >
                  <span
                    style={{
                      padding: '10px 12px',
                      borderRight: '1px solid #e5e5e5',
                      color: '#888',
                      fontSize: 14,
                      background: '#f9f9f9',
                    }}
                  >
                    R$
                  </span>
                  <input
                    id="encerrar-close-bal"
                    value={closeBal}
                    onChange={(e) => setCloseBal(e.target.value)}
                    inputMode="decimal"
                    placeholder="0,00"
                    style={{
                      flex: 1,
                      padding: '10px 12px',
                      border: 'none',
                      outline: 'none',
                      fontSize: 14,
                    }}
                  />
                </div>
              </div>

              {diffPreview != null && (
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    padding: '10px 14px',
                    borderRadius: 10,
                    background: diffPreview >= -0.009 ? '#f0fdf4' : '#fef2f2',
                    border: `1px solid ${diffPreview >= -0.009 ? '#bbf7d0' : '#fecaca'}`,
                  }}
                >
                  <span style={{ fontSize: 13, color: '#555' }}>Diferença</span>
                  <strong
                    style={{
                      fontSize: 14,
                      color: diffPreview >= -0.009 ? '#065f46' : '#dc2626',
                    }}
                  >
                    {formatBrl(diffPreview)}
                  </strong>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => void handleClose()}
              disabled={busy || closeInformedNum == null}
              style={{
                width: '100%',
                padding: '12px 16px',
                borderRadius: 12,
                border: 'none',
                background: closeInformedNum == null || busy ? '#ccc' : '#f0642f',
                color: '#fff',
                fontWeight: 700,
                fontSize: 14,
                cursor: closeInformedNum == null || busy ? 'not-allowed' : 'pointer',
              }}
            >
              {busy
                ? 'Fechando caixa…'
                : handoffErrors.length > 0
                  ? 'Fechar mesmo assim'
                  : 'Fechar caixa'}
            </button>
          </>
        )}

        {step !== 'resumo' && (
          <button
            type="button"
            onClick={() => setStep(step === 'gaveta' ? 'pendencias' : 'resumo')}
            disabled={busy}
            style={{
              width: '100%',
              padding: '10px 16px',
              borderRadius: 12,
              border: 'none',
              background: 'transparent',
              fontWeight: 400,
              fontSize: 13,
              cursor: 'pointer',
              color: '#888',
              marginTop: 10,
            }}
          >
            ← Voltar
          </button>
        )}
      </div>
    </div>
  );
};
