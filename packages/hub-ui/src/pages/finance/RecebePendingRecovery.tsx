import { useEffect, useState } from 'react';
import { getStoredClinicId, usePermissions } from '@petimi/web-core';
import { hubRecebeApi } from '../../api/hubRecebeApi';
import { RecebePaymentSidePanel } from './RecebePaymentSidePanel';

type Props = {
  comandaId: string;
  onChanged?: () => void;
};

/**
 * Recupera, dentro do painel «Ver cobrança», uma cobrança integrada em andamento
 * ou pendente de regularização. Não oferece geração de nova cobrança.
 */
export function RecebePendingRecovery({ comandaId, onChanged }: Props) {
  const clinicId = getStoredClinicId();
  const { hasPermission } = usePermissions();
  const canRead = hasPermission('hub.recebe.read') || hasPermission('hub.recebe.create');
  const [channel, setChannel] = useState<'link' | 'tap' | null>(null);

  useEffect(() => {
    if (!clinicId || !comandaId || !canRead) {
      setChannel(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const { intents } = await hubRecebeApi.listIntents(clinicId, 'comanda', comandaId);
        const open = intents.find((intent) =>
          ['open', 'creating', 'creation_unknown'].includes(String(intent.status)),
        );
        if (open) {
          if (!cancelled) setChannel(open.channel === 'infinite_tap' ? 'tap' : 'link');
          return;
        }
        const latestTap = intents.find((intent) => intent.channel === 'infinite_tap');
        if (!latestTap) {
          if (!cancelled) setChannel(null);
          return;
        }
        const previous = await hubRecebeApi.getTapIntent(latestTap.id, clinicId);
        const txn = previous.transaction;
        const unresolved = Boolean(
          txn &&
            (['unallocated', 'partially_allocated', 'needs_review'].includes(String(txn.accounting_status)) ||
              txn.provider_status === 'refund_reported'),
        );
        const lateCandidate =
          !txn &&
          ['cancelled_locally', 'expired', 'superseded'].includes(String(latestTap.status)) &&
          Boolean(previous.handoff?.claimed_at || previous.handoff?.status === 'returned');
        if (!cancelled) setChannel(unresolved || lateCandidate ? 'tap' : null);
      } catch {
        if (!cancelled) setChannel(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [clinicId, comandaId, canRead]);

  if (!clinicId || !channel) return null;

  return (
    <section className="hub-checkout-drawer__section" data-testid="recebe-pending-recovery">
      <h3 className="hub-checkout-drawer__section-title">Cobrança integrada pendente</h3>
      <RecebePaymentSidePanel
        embedded
        open
        onClose={() => undefined}
        clinicId={clinicId}
        sourceType="comanda"
        sourceId={comandaId}
        channel={channel}
        onChanged={onChanged}
      />
    </section>
  );
}
