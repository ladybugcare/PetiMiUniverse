import React from 'react';

function formatBrl(n: number): string {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(n);
}

export type CaixaMetricFilter = 'sem_comanda' | 'a_receber' | 'comanda_aberta';

type MetricButtonProps = {
  label: string;
  value: string;
  hint: string;
  alert?: boolean;
  positive?: boolean;
  onClick?: () => void;
};

function MetricTile({ label, value, hint, alert, positive, onClick }: MetricButtonProps) {
  const className = `hub-caixa-page__metric${alert ? ' hub-caixa-page__metric--alert' : ''}`;
  const body = (
    <>
      <span className="hub-caixa-page__metric-label">{label}</span>
      <span className={`hub-caixa-page__metric-value${positive ? ' hub-caixa-page__metric-value--pos' : ''}`}>
        {value}
      </span>
      <span className="hub-caixa-page__metric-hint">{hint}</span>
    </>
  );
  if (!onClick) {
    return <div className={className}>{body}</div>;
  }
  return (
    <button type="button" className={className} onClick={onClick}>
      {body}
    </button>
  );
}

export type CaixaMetricsRowProps = {
  loading: boolean;
  /** Sem cobrança no painel do dia em tela. */
  pending: number;
  /** Pendências da unidade (outros dias), para o hint. */
  pendingUnit?: number;
  cashOpen: boolean;
  cashOpenedAt: string | null | undefined;
  /** Total recebido na sessão (todos os métodos). */
  sessionReceivedTotal: number;
  /** Soma em aberto no painel do dia + comandas extras. */
  dayPendingTotal: number;
  expectedBalance: number;
  dayBoardCount: number;
  onFilterQueue?: (filter: CaixaMetricFilter) => void;
};

export const CaixaMetricsRow: React.FC<CaixaMetricsRowProps> = ({
  loading,
  pending,
  pendingUnit,
  sessionReceivedTotal,
  dayPendingTotal,
  expectedBalance,
  dayBoardCount,
  onFilterQueue,
}) => {
  const dash = '—';
  const extraPending =
    pendingUnit != null && pendingUnit > pending ? pendingUnit - pending : 0;
  const pendingHint =
    extraPending > 0
      ? `${pending} neste dia · ${pendingUnit} na unidade`
      : 'Pendentes de gerar cobrança';

  if (loading) {
    return (
      <div className="hub-caixa-page__metrics" aria-live="polite">
        {[1, 2, 3, 4].map((i) => (
          <div key={i} className="hub-caixa-page__metric">
            <span className="hub-caixa-page__metric-label">…</span>
            <span className="hub-caixa-page__metric-value">{dash}</span>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="hub-caixa-page__metrics" aria-live="polite">
      <MetricTile
        label="Sem cobrança"
        value={String(pending)}
        hint={pendingHint}
        alert={pending > 0 || extraPending > 0}
        onClick={onFilterQueue ? () => onFilterQueue('sem_comanda') : undefined}
      />
      <MetricTile
        label="A receber"
        value={formatBrl(dayPendingTotal)}
        hint={
          dayPendingTotal > 0.009
            ? 'Cobranças e comandas ainda em aberto'
            : `${dayBoardCount} atendimento(s) no painel`
        }
        alert={dayPendingTotal > 0.009}
        onClick={onFilterQueue ? () => onFilterQueue('a_receber') : undefined}
      />
      <MetricTile
        label="Recebido no turno"
        value={formatBrl(sessionReceivedTotal)}
        hint="Todos os métodos"
        positive={sessionReceivedTotal > 0.009}
      />
      <MetricTile
        label="Saldo da gaveta"
        value={formatBrl(expectedBalance)}
        hint="Inicial + dinheiro ± movimentos"
      />
    </div>
  );
};
