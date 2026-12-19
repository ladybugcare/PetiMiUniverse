import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, Building2, Loader2, Package, Receipt, Sparkles, User } from 'lucide-react';
import { getStoredClinicId } from '@petimi/web-core';
import {
  hubFiscalApi,
  isHubFiscalApiUnavailable,
  type HubFiscalDocumentOutcome,
  type HubFiscalDocumentPlanResponse,
  type HubFiscalEmitter,
  type HubFiscalIssueItem,
  type HubFiscalNfseHomologIssueResponse,
  type HubFiscalPaymentMethod,
  type HubFiscalSimulateResponse,
  type HubFiscalTomadorInput,
} from '../../api/hubFiscalApi';
import { hubGuardiansApi, type HubGuardian } from '../../api/hubGuardiansApi';
import { hubInventoryApi, type HubInventoryItem } from '../../api/hubInventoryApi';
import { hubServiceTypesApi, type HubServiceType } from '../../api/hubServiceTypesApi';
import { HubSidePanel } from '../../components/HubSidePanel';
import { HubSearchableCombobox, type HubComboboxOption } from '../../components/HubSearchableCombobox';
import {
  fiscalModelLabel,
  fiscalTaxIdKind,
  formatFiscalCents,
  formatFiscalCnpj,
  formatFiscalTaxIdInput,
  normalizeFiscalTaxId,
} from './fiscalUiLabels';
import HubFiscalCatalogBindingBlock from './HubFiscalCatalogBindingBlock';
import '../clientes/clientes.css';

export type FiscalIssueMode = 'sim' | 'homolog';

type Props = {
  open: boolean;
  onClose: () => void;
  onIssued?: () => void;
};

type IssueLine = {
  key: string;
  kind: 'service' | 'product';
  catalogId: string;
  name: string;
  quantity: string;
  unitPrice: string;
  discount: string;
};

const MODE_COPY: Record<FiscalIssueMode, { title: string; blurb: string; submit: string; tone: 'sim' | 'homolog' }> = {
  sim: {
    title: 'Simular emissão',
    blurb:
      'Serviços e produtos do catálogo, com quantidade e desconto. Mostra quantas NFS-e e NFC-e seriam geradas e simula cada uma. Nada é enviado nem registrado.',
    submit: 'Simular',
    tone: 'sim',
  },
  homolog: {
    title: 'NFS-e · homologação na SEFIN',
    blurb:
      'Envia ao ambiente de homologação da SEFIN os serviços do catálogo. Cada documento recebe numeração própria e pode ser retomado se a resposta não chegar. Não é produção.',
    submit: 'Emitir em homologação',
    tone: 'homolog',
  },
};

const PAYMENT_OPTIONS: Array<{ value: HubFiscalPaymentMethod; label: string }> = [
  { value: '01', label: 'Dinheiro' },
  { value: '03', label: 'Cartão de crédito' },
  { value: '04', label: 'Cartão de débito' },
  { value: '17', label: 'PIX' },
  { value: '99', label: 'Outros' },
];

const OUTCOME_COPY: Record<string, string> = {
  authorized: 'Autorizada',
  rejected: 'Rejeitada pela SEFIN',
  unknown: 'Resultado não confirmado',
  in_progress: 'Em processamento',
  already_final: 'Já concluída',
  lease_lost: 'Em processamento por outra tentativa',
  blocked: 'Bloqueada',
};

function moneyFromNumber(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '';
  return n.toFixed(2).replace('.', ',');
}

/** Valor em reais (pt-BR) → centavos; NaN quando inválido. */
function moneyToCents(raw: string, allowZero = false): number {
  const trimmed = String(raw).trim();
  if (!trimmed) return allowZero ? 0 : NaN;
  const n = Number(trimmed.replace(/\./g, '').replace(',', '.'));
  if (!Number.isFinite(n) || n < 0 || (!allowZero && n === 0)) return NaN;
  return Math.round(n * 100);
}

function parseQuantity(raw: string): number {
  const n = Number(String(raw).trim().replace(',', '.'));
  if (!Number.isFinite(n) || n <= 0 || Math.round(n * 1000) !== n * 1000) return NaN;
  return n;
}

function newKey(prefix: string): string {
  const rnd =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${rnd}`;
}

function lineProblem(line: IssueLine): string | null {
  const q = parseQuantity(line.quantity);
  if (!Number.isFinite(q)) return 'Quantidade inválida (até 3 casas decimais).';
  const unit = moneyToCents(line.unitPrice);
  if (!Number.isFinite(unit)) return 'Informe o valor unitário.';
  const discount = moneyToCents(line.discount, true);
  if (!Number.isFinite(discount)) return 'Desconto inválido.';
  if (discount >= Math.round(q * unit)) return 'O desconto deve ser menor que o valor do item.';
  return null;
}

function lineToItem(line: IssueLine): HubFiscalIssueItem {
  return {
    kind: line.kind,
    id: line.catalogId,
    quantity: parseQuantity(line.quantity),
    unit_price_cents: moneyToCents(line.unitPrice),
    discount_cents: moneyToCents(line.discount, true),
  };
}

const HubFiscalIssueDrawer: React.FC<Props> = ({ open, onClose, onIssued }) => {
  const clinicId = getStoredClinicId();
  const [step, setStep] = useState<'pick' | 'form'>('pick');
  const [mode, setMode] = useState<FiscalIssueMode | null>(null);

  const [emitters, setEmitters] = useState<HubFiscalEmitter[]>([]);
  const [unitNameById, setUnitNameById] = useState<Record<string, string>>({});
  const [unitId, setUnitId] = useState('');

  const [guardians, setGuardians] = useState<HubGuardian[]>([]);
  const [tomadorMode, setTomadorMode] = useState<'catalog' | 'informed'>('catalog');
  const [guardianId, setGuardianId] = useState('');
  const [tomadorTaxId, setTomadorTaxId] = useState('');
  const [tomadorNome, setTomadorNome] = useState('');

  const [services, setServices] = useState<HubServiceType[]>([]);
  const [products, setProducts] = useState<HubInventoryItem[]>([]);
  const [lines, setLines] = useState<IssueLine[]>([]);
  const [pendingServiceId, setPendingServiceId] = useState('');
  const [pendingProductId, setPendingProductId] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<HubFiscalPaymentMethod>('17');

  const [plan, setPlan] = useState<HubFiscalDocumentPlanResponse | null>(null);
  const [planBusy, setPlanBusy] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  const [taxTarget, setTaxTarget] = useState<{ kind: 'service' | 'product'; id: string } | null>(null);
  const [taxRefreshKey, setTaxRefreshKey] = useState(0);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [simResult, setSimResult] = useState<HubFiscalSimulateResponse | null>(null);
  const [issueResult, setIssueResult] = useState<HubFiscalNfseHomologIssueResponse | null>(null);
  /** Mesma chave enquanto o conteúdo do pedido não muda: reenviar após falha de rede não duplica. */
  const requestKeyRef = useRef<{ fingerprint: string; key: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    setStep('pick');
    setMode(null);
    setError(null);
    setSimResult(null);
    setIssueResult(null);
    setUnitId('');
    setGuardianId('');
    setTomadorMode('catalog');
    setTomadorTaxId('');
    setTomadorNome('');
    setLines([]);
    setPendingServiceId('');
    setPendingProductId('');
    setPaymentMethod('17');
    setPlan(null);
    setPlanError(null);
    setTaxTarget(null);
    requestKeyRef.current = null;
  }, [open]);

  useEffect(() => {
    if (!open || !clinicId) return;
    let cancelled = false;
    Promise.all([
      hubFiscalApi.listEmitters(clinicId),
      hubGuardiansApi.list(clinicId, false, { status: 'active' }),
      hubServiceTypesApi.list(clinicId),
      hubInventoryApi.items.list(clinicId),
      hubFiscalApi.getEligibilityPreview(clinicId).catch(() => null),
    ])
      .then(([em, gu, st, inv, eligibility]) => {
        if (cancelled) return;
        setEmitters(em.emitters ?? []);
        setGuardians(gu.guardians ?? []);
        setServices((st.service_types ?? []).filter((s) => s.active && !s.is_addon));
        setProducts((inv.items ?? []).filter((i) => i.active));
        const names: Record<string, string> = {};
        for (const u of eligibility?.units ?? []) {
          if (u.unit_id && u.unit_name) names[u.unit_id] = u.unit_name;
        }
        for (const emitter of em.emitters ?? []) {
          for (const link of emitter.unit_links ?? []) {
            if (link.unit_id && link.unit_name) names[link.unit_id] = link.unit_name;
          }
        }
        setUnitNameById(names);
      })
      .catch((e) => {
        if (cancelled) return;
        if (!isHubFiscalApiUnavailable(e)) {
          setError(e instanceof Error ? e.message : 'Não foi possível carregar os cadastros.');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, clinicId]);

  /** Unidades com emitente vigente; em homologação, só emitentes prontos. */
  const unitChoices = useMemo(() => {
    const out: Array<{ unitId: string; unitName: string; emitter: HubFiscalEmitter }> = [];
    for (const em of emitters) {
      if (mode === 'homolog' && !em.homologation_ready) continue;
      for (const link of em.unit_links ?? []) {
        out.push({
          unitId: link.unit_id,
          unitName: link.unit_name?.trim() || unitNameById[link.unit_id]?.trim() || 'Unidade sem nome',
          emitter: em,
        });
      }
    }
    return out;
  }, [emitters, mode, unitNameById]);

  useEffect(() => {
    if (step !== 'form') return;
    if (unitChoices.length === 1) setUnitId(unitChoices[0].unitId);
    else if (unitId && !unitChoices.some((c) => c.unitId === unitId)) setUnitId('');
  }, [unitChoices, step, unitId]);

  const choice = unitChoices.find((c) => c.unitId === unitId) ?? null;
  const emitter = choice?.emitter ?? null;

  const unitOptions = useMemo(
    (): HubComboboxOption[] =>
      unitChoices.map((c) => ({
        value: c.unitId,
        label: `${c.unitName} · ${c.emitter.legal_name}`,
        searchText: `${c.unitName} ${c.emitter.legal_name} ${c.emitter.cnpj}`,
      })),
    [unitChoices],
  );

  useEffect(() => {
    if (tomadorMode !== 'catalog' || !guardianId) return;
    const g = guardians.find((x) => x.id === guardianId);
    if (!g) return;
    setTomadorNome(g.client_kind === 'company' ? g.legal_name?.trim() || g.full_name : g.full_name);
    setTomadorTaxId(g.tax_id ? formatFiscalTaxIdInput(g.tax_id) : '');
  }, [guardianId, guardians, tomadorMode]);

  const tomadorKind = fiscalTaxIdKind(tomadorTaxId);
  const tomador: HubFiscalTomadorInput | null = useMemo(() => {
    if (tomadorMode === 'catalog') {
      return guardianId && tomadorKind ? { hub_guardian_id: guardianId } : null;
    }
    if (!tomadorKind || !tomadorNome.trim()) return null;
    return { tax_id: normalizeFiscalTaxId(tomadorTaxId), name: tomadorNome.trim() };
  }, [tomadorMode, guardianId, tomadorKind, tomadorTaxId, tomadorNome]);

  const linesValid = lines.length > 0 && lines.every((l) => lineProblem(l) === null);
  const items = useMemo(() => (linesValid ? lines.map(lineToItem) : null), [lines, linesValid]);

  useEffect(() => {
    if (!clinicId || !unitId || !tomador || !items) {
      setPlan(null);
      setPlanError(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setPlanBusy(true);
      hubFiscalApi
        .planDocuments(clinicId, { unit_id: unitId, tomador, items })
        .then((p) => {
          if (cancelled) return;
          setPlan(p);
          setPlanError(null);
        })
        .catch((e) => {
          if (cancelled) return;
          setPlan(null);
          setPlanError(e instanceof Error ? e.message : 'Não foi possível calcular a prévia.');
        })
        .finally(() => {
          if (!cancelled) setPlanBusy(false);
        });
    }, 350);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [clinicId, unitId, tomador, items, taxRefreshKey]);

  const resolutionFor = (idx: number) => plan?.item_resolutions[idx] ?? null;
  const blockedFor = (idx: number) => {
    const key = plan?.item_resolutions[idx]?.key;
    return key ? plan?.blocked_items.find((b) => b.key === key) ?? null : null;
  };

  const nfceDoc = plan?.documents.find((d) => d.model === 'nfce') ?? null;
  const planReady =
    Boolean(plan) &&
    plan!.conservation_ok &&
    plan!.blocked_items.length === 0 &&
    plan!.documents.length > 0 &&
    (mode !== 'homolog' || plan!.totals.nfce_count === 0);

  const canSubmit = Boolean(clinicId && mode && unitId && tomador && items && planReady && !planBusy);

  const addLine = (kind: 'service' | 'product', id: string) => {
    if (kind === 'service') {
      const svc = services.find((s) => s.id === id);
      if (!svc) return;
      setLines((prev) => [
        ...prev,
        {
          key: newKey('ln'),
          kind,
          catalogId: svc.id,
          name: svc.name,
          quantity: '1',
          unitPrice: moneyFromNumber(svc.sale_amount),
          discount: '',
        },
      ]);
      setPendingServiceId('');
    } else {
      const item = products.find((p) => p.id === id);
      if (!item) return;
      setLines((prev) => [
        ...prev,
        {
          key: newKey('ln'),
          kind,
          catalogId: item.id,
          name: item.name,
          quantity: '1',
          unitPrice: moneyFromNumber(item.sale_amount),
          discount: '',
        },
      ]);
      setPendingProductId('');
    }
  };

  const updateLine = (key: string, patch: Partial<IssueLine>) =>
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  const removeLine = (key: string) => setLines((prev) => prev.filter((l) => l.key !== key));

  const pickMode = (next: FiscalIssueMode) => {
    setMode(next);
    setStep('form');
    setError(null);
    setSimResult(null);
    setIssueResult(null);
    if (next === 'homolog') setLines((prev) => prev.filter((l) => l.kind === 'service'));
  };

  const requestKeyFor = (payload: unknown): string => {
    const fingerprint = JSON.stringify(payload);
    if (requestKeyRef.current?.fingerprint !== fingerprint) {
      requestKeyRef.current = { fingerprint, key: newKey('hub-issue') };
    }
    return requestKeyRef.current.key;
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!clinicId || !mode || !unitId || !tomador || !items || !plan) return;
    setBusy(true);
    setError(null);
    setSimResult(null);
    setIssueResult(null);
    try {
      if (mode === 'sim') {
        const res = await hubFiscalApi.simulateIssue(clinicId, {
          unit_id: unitId,
          tomador,
          items,
          payments: nfceDoc ? [{ t_pag: paymentMethod, amount_cents: nfceDoc.total_net_cents }] : undefined,
        });
        setSimResult(res);
      } else {
        const payload = { unit_id: unitId, tomador, items };
        const res = await hubFiscalApi.issueNfseHomolog(clinicId, {
          ...payload,
          request_key: requestKeyFor(payload),
        });
        setIssueResult(res);
        onIssued?.();
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Não foi possível concluir a emissão.';
      setError(
        mode === 'homolog'
          ? `${message} Se a resposta não chegou, envie novamente: o pedido não será duplicado.`
          : message,
      );
    } finally {
      setBusy(false);
    }
  };

  const copy = mode ? MODE_COPY[mode] : null;
  const selectedGuardian = guardians.find((g) => g.id === guardianId) ?? null;

  const guardianOptions = useMemo(
    (): HubComboboxOption[] =>
      guardians.map((g) => ({
        value: g.id,
        label: g.client_kind === 'company' ? g.legal_name?.trim() || g.full_name : g.full_name,
        searchText: `${g.full_name} ${g.legal_name ?? ''} ${g.tax_id ?? ''} ${g.phone ?? ''} ${g.email ?? ''}`,
      })),
    [guardians],
  );
  const serviceOptions = useMemo(
    (): HubComboboxOption[] =>
      services.map((s) => ({
        value: s.id,
        label: s.name,
        searchText: `${s.code} ${s.service_group} ${s.description ?? ''}`,
      })),
    [services],
  );
  const productOptions = useMemo(
    (): HubComboboxOption[] =>
      products.map((p) => ({
        value: p.id,
        label: p.name,
        searchText: `${p.store_sku ?? ''} ${p.ean ?? ''} ${p.description ?? ''}`,
      })),
    [products],
  );

  const renderOutcome = (d: HubFiscalDocumentOutcome, idx: number) => (
    <li key={d.document_id} className="hub-fiscal__list-item hub-fiscal__list-item--stack">
      <p className="hub-fiscal__list-item-title">
        NFS-e {idx + 1} · {OUTCOME_COPY[d.result] ?? d.result}
        {d.n_nfse ? ` · nº ${d.n_nfse}` : ''}
      </p>
      <p className="hub-fiscal__list-item-sub">
        {d.c_stat ? `${d.c_stat} — ${d.x_motivo ?? ''}` : d.message}
      </p>
      {d.access_key ? <code className="hub-fiscal__muted-note">{d.access_key}</code> : null}
      {d.actions.length > 0 ? (
        <ul className="hub-fiscal__muted-note">
          {d.actions.map((a) => (
            <li key={a}>{a}</li>
          ))}
        </ul>
      ) : null}
    </li>
  );

  return (
    <HubSidePanel
      open={open}
      onClose={onClose}
      title="Emitir documento"
      subtitle="Somente homologação. Emissão em produção permanece bloqueada."
      size="wide"
      contentKey={step + (mode ?? '')}
      footer={
        step === 'form' ? (
          <div className="hub-fiscal__modal-footer">
            <button
              type="button"
              className="hub-fiscal__btn-secondary"
              onClick={() => {
                setStep('pick');
                setMode(null);
              }}
              disabled={busy}
            >
              Voltar
            </button>
            <button
              type="submit"
              form="hub-fiscal-issue-form"
              className="hub-fiscal__btn-primary"
              disabled={busy || !canSubmit}
            >
              {busy ? (
                <>
                  <Loader2 size={16} className="hub-fiscal__spin" aria-hidden />
                  Processando…
                </>
              ) : (
                copy?.submit ?? 'Emitir'
              )}
            </button>
          </div>
        ) : undefined
      }
    >
      {step === 'pick' ? (
        <div className="hub-fiscal__issue-pick">
          <p className="hub-fiscal__card-desc">
            A emissão usa os cadastros da clínica: unidade, cliente, serviços e produtos. Descrições, códigos
            e tributação vêm do catálogo e dos perfis aprovados.
          </p>
          {(Object.keys(MODE_COPY) as FiscalIssueMode[]).map((key) => {
            const item = MODE_COPY[key];
            return (
              <button
                key={key}
                type="button"
                className={`hub-fiscal__issue-option hub-fiscal__issue-option--${item.tone}`}
                onClick={() => pickMode(key)}
              >
                <strong>{item.title}</strong>
                <span>{item.blurb}</span>
              </button>
            );
          })}
          <p className="hub-fiscal__muted-note">
            NFC-e ainda não é transmitida à SEFAZ; use a simulação para conferir os documentos.
          </p>
        </div>
      ) : (
        <form id="hub-fiscal-issue-form" className="hub-fiscal__homolog-form" onSubmit={submit}>
          {copy ? (
            <div className={`hub-fiscal__mode-banner hub-fiscal__mode-banner--${copy.tone}`}>
              <strong>{copy.title}</strong>
              <p>{copy.blurb}</p>
            </div>
          ) : null}

          <section className="hub-fiscal__issue-section">
            <h3 className="hub-fiscal__issue-section-title">
              <Building2 size={16} strokeWidth={1.8} aria-hidden />
              Unidade e emitente
            </h3>
            <div className="hub-clientes__field">
              <label className="hub-clientes__label" htmlFor="fiscal-issue-unit">
                Unidade
              </label>
              <HubSearchableCombobox
                id="fiscal-issue-unit"
                options={unitOptions}
                value={unitId}
                onChange={setUnitId}
                placeholder={
                  unitChoices.length === 0
                    ? mode === 'homolog'
                      ? 'Nenhuma unidade com emitente pronto para homologação'
                      : 'Nenhuma unidade com emitente vinculado'
                    : 'Buscar unidade…'
                }
                searchPlaceholder="Unidade ou emitente"
                ariaLabel="Unidade"
                triggerIcon={<Building2 size={18} strokeWidth={2} aria-hidden />}
                clearable={unitChoices.length > 1}
              />
            </div>
            {unitChoices.length === 0 ? (
              <p className="hub-fiscal__config-hint" role="status">
                <AlertTriangle size={14} aria-hidden />
                Vincule um emitente à unidade em{' '}
                <Link to="/hub/fiscal/onboarding" className="hub-fiscal__link">
                  Configuração fiscal
                </Link>
                .
              </p>
            ) : null}
            {emitter ? (
              <div className="hub-fiscal__snapshot-card" aria-label="Emitente da unidade">
                <p className="hub-fiscal__snapshot-card-title">Emitente vigente da unidade</p>
                <dl className="hub-fiscal__issue-readonly">
                  <div>
                    <dt>Razão social</dt>
                    <dd>{emitter.legal_name}</dd>
                  </div>
                  <div>
                    <dt>CNPJ</dt>
                    <dd>{formatFiscalCnpj(emitter.cnpj)}</dd>
                  </div>
                  <div>
                    <dt>Município</dt>
                    <dd>{emitter.x_mun?.trim() || '—'}</dd>
                  </div>
                </dl>
              </div>
            ) : null}
          </section>

          <section className="hub-fiscal__issue-section">
            <h3 className="hub-fiscal__issue-section-title">
              <User size={16} strokeWidth={1.8} aria-hidden />
              Cliente (tomador)
            </h3>
            <div className="hub-fiscal__issue-tomador-toggle" role="group" aria-label="Origem do tomador">
              <button
                type="button"
                className={tomadorMode === 'catalog' ? 'hub-fiscal__chip hub-fiscal__chip--on' : 'hub-fiscal__chip'}
                onClick={() => setTomadorMode('catalog')}
              >
                Cliente cadastrado
              </button>
              <button
                type="button"
                className={tomadorMode === 'informed' ? 'hub-fiscal__chip hub-fiscal__chip--on' : 'hub-fiscal__chip'}
                onClick={() => {
                  setTomadorMode('informed');
                  setGuardianId('');
                  setTomadorTaxId('');
                  setTomadorNome('');
                }}
              >
                Informar CPF/CNPJ
              </button>
            </div>
            {tomadorMode === 'catalog' ? (
              <>
                <div className="hub-clientes__field">
                  <label className="hub-clientes__label" htmlFor="fiscal-issue-guardian">
                    Cliente
                  </label>
                  <HubSearchableCombobox
                    id="fiscal-issue-guardian"
                    options={guardianOptions}
                    value={guardianId}
                    onChange={setGuardianId}
                    placeholder="Buscar por nome, CPF ou CNPJ…"
                    searchPlaceholder="Nome, documento, telefone"
                    ariaLabel="Cliente"
                    triggerIcon={<User size={18} strokeWidth={2} aria-hidden />}
                    enterCommitsUniqueMatch={false}
                  />
                </div>
                {selectedGuardian ? (
                  <div className="hub-fiscal__snapshot-card" aria-label="Dados do tomador">
                    <dl className="hub-fiscal__issue-readonly">
                      <div>
                        <dt>Nome</dt>
                        <dd>{tomadorNome || '—'}</dd>
                      </div>
                      <div>
                        <dt>{selectedGuardian.client_kind === 'company' ? 'CNPJ' : 'CPF'}</dt>
                        <dd>{tomadorTaxId || '—'}</dd>
                      </div>
                    </dl>
                  </div>
                ) : null}
                {guardianId && !tomadorKind ? (
                  <p className="hub-fiscal__config-hint" role="status">
                    <AlertTriangle size={14} aria-hidden />
                    O cadastro deste cliente não tem CPF/CNPJ válido. Complete o documento na ficha do cliente
                    ou use «Informar CPF/CNPJ» para emitir. Atendimento e cobrança não dependem disso.
                  </p>
                ) : null}
              </>
            ) : (
              <div className="hub-fiscal__issue-fields-grid">
                <div className="hub-clientes__field">
                  <label className="hub-clientes__label" htmlFor="fiscal-issue-tomador-doc">
                    CPF (pessoa física) ou CNPJ (pessoa jurídica)
                  </label>
                  <input
                    id="fiscal-issue-tomador-doc"
                    className="hub-clientes__input"
                    value={tomadorTaxId}
                    onChange={(e) => setTomadorTaxId(formatFiscalTaxIdInput(e.target.value))}
                    autoComplete="off"
                    maxLength={18}
                    placeholder="000.000.000-00 ou 00.000.000/0000-00"
                  />
                  {tomadorTaxId && !tomadorKind ? (
                    <span className="hub-fiscal__muted-note">Documento inválido (confira os dígitos verificadores).</span>
                  ) : null}
                </div>
                <div className="hub-clientes__field">
                  <label className="hub-clientes__label" htmlFor="fiscal-issue-tomador-nome">
                    {tomadorKind === 'cnpj' ? 'Razão social' : 'Nome completo'}
                  </label>
                  <input
                    id="fiscal-issue-tomador-nome"
                    className="hub-clientes__input"
                    value={tomadorNome}
                    onChange={(e) => setTomadorNome(e.target.value)}
                    autoComplete="off"
                  />
                </div>
                <p className="hub-fiscal__muted-note hub-fiscal__issue-field-span2">
                  Se o documento pertencer a um cliente cadastrado, os dados do cadastro serão usados.
                </p>
              </div>
            )}
          </section>

          <section className="hub-fiscal__issue-section">
            <h3 className="hub-fiscal__issue-section-title">
              <Sparkles size={16} strokeWidth={1.8} aria-hidden />
              Itens
            </h3>
            {lines.length > 0 ? (
              <ul className="hub-fiscal__list" style={{ marginBottom: 12 }}>
                {lines.map((line, idx) => {
                  const resolution = resolutionFor(idx);
                  const blocked = blockedFor(idx);
                  const problem = lineProblem(line);
                  return (
                    <li
                      key={line.key}
                      className="hub-fiscal__list-item hub-fiscal__list-item--stack"
                      style={{ flexDirection: 'column', gap: 10, alignItems: 'stretch' }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
                        <p className="hub-fiscal__list-item-title">
                          {line.kind === 'service' ? 'Serviço' : 'Produto'} · {line.name}
                          {resolution && !blocked ? (
                            <span className="hub-fiscal__badge hub-fiscal__badge--ok">Pronto</span>
                          ) : blocked ? (
                            <span className="hub-fiscal__badge hub-fiscal__badge--pending">Pendente</span>
                          ) : null}
                        </p>
                        <button
                          type="button"
                          className="hub-fiscal__btn-secondary"
                          onClick={() => removeLine(line.key)}
                          disabled={busy}
                        >
                          Remover
                        </button>
                      </div>
                      <div className="hub-fiscal__issue-fields-grid">
                        <div className="hub-clientes__field">
                          <label className="hub-clientes__label" htmlFor={`${line.key}-qty`}>
                            Quantidade
                          </label>
                          <input
                            id={`${line.key}-qty`}
                            className="hub-clientes__input"
                            value={line.quantity}
                            onChange={(e) => updateLine(line.key, { quantity: e.target.value })}
                            inputMode="decimal"
                          />
                        </div>
                        <div className="hub-clientes__field">
                          <label className="hub-clientes__label" htmlFor={`${line.key}-price`}>
                            Valor unitário (R$)
                          </label>
                          <input
                            id={`${line.key}-price`}
                            className="hub-clientes__input"
                            value={line.unitPrice}
                            onChange={(e) => updateLine(line.key, { unitPrice: e.target.value })}
                            inputMode="decimal"
                            placeholder="0,00"
                          />
                        </div>
                        <div className="hub-clientes__field">
                          <label className="hub-clientes__label" htmlFor={`${line.key}-discount`}>
                            Desconto (R$)
                          </label>
                          <input
                            id={`${line.key}-discount`}
                            className="hub-clientes__input"
                            value={line.discount}
                            onChange={(e) => updateLine(line.key, { discount: e.target.value })}
                            inputMode="decimal"
                            placeholder="0,00"
                          />
                        </div>
                        <div className="hub-clientes__field">
                          <span className="hub-clientes__label">Líquido</span>
                          <strong>{resolution ? formatFiscalCents(resolution.net_cents) : '—'}</strong>
                        </div>
                      </div>
                      {problem ? (
                        <p className="hub-fiscal__config-hint" role="status">
                          <AlertTriangle size={14} aria-hidden />
                          {problem}
                        </p>
                      ) : null}
                      {blocked ? (
                        <p className="hub-fiscal__config-hint" role="status">
                          <AlertTriangle size={14} aria-hidden />
                          {blocked.reason}
                          {emitter ? (
                            <button
                              type="button"
                              className="hub-fiscal__btn-secondary"
                              style={{ marginLeft: 8 }}
                              onClick={() => setTaxTarget({ kind: line.kind, id: line.catalogId })}
                            >
                              Configurar tributação
                            </button>
                          ) : null}
                        </p>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="hub-fiscal__muted-note">Adicione serviços{mode === 'sim' ? ' e produtos' : ''} do catálogo.</p>
            )}
            <div className="hub-fiscal__issue-fields-grid">
              <div className="hub-clientes__field">
                <label className="hub-clientes__label" htmlFor="fiscal-issue-service-add">
                  Incluir serviço
                </label>
                <HubSearchableCombobox
                  id="fiscal-issue-service-add"
                  options={serviceOptions}
                  value={pendingServiceId}
                  onChange={(id) => {
                    setPendingServiceId(id);
                    if (id) addLine('service', id);
                  }}
                  placeholder="Buscar serviço…"
                  searchPlaceholder="Nome ou código"
                  ariaLabel="Adicionar serviço"
                  triggerIcon={<Sparkles size={18} strokeWidth={2} aria-hidden />}
                />
              </div>
              {mode === 'sim' ? (
                <div className="hub-clientes__field">
                  <label className="hub-clientes__label" htmlFor="fiscal-issue-product-add">
                    Incluir produto
                  </label>
                  <HubSearchableCombobox
                    id="fiscal-issue-product-add"
                    options={productOptions}
                    value={pendingProductId}
                    onChange={(id) => {
                      setPendingProductId(id);
                      if (id) addLine('product', id);
                    }}
                    placeholder="Buscar produto…"
                    searchPlaceholder="Nome, SKU ou EAN"
                    ariaLabel="Adicionar produto"
                    triggerIcon={<Package size={18} strokeWidth={2} aria-hidden />}
                  />
                </div>
              ) : null}
            </div>
            <p className="hub-fiscal__muted-note">
              Valores e descontos valem só para esta emissão; o catálogo não é alterado.
            </p>
            {taxTarget && clinicId && emitter ? (
              <div className="hub-fiscal__snapshot-card" style={{ marginTop: '0.75rem' }}>
                <HubFiscalCatalogBindingBlock
                  clinicId={clinicId}
                  kind={taxTarget.kind}
                  targetId={taxTarget.id}
                  emitterId={emitter.id}
                  compact
                  onSaved={() => {
                    setTaxRefreshKey((k) => k + 1);
                    setTaxTarget(null);
                  }}
                />
              </div>
            ) : null}
          </section>

          <section className="hub-fiscal__issue-section">
            <h3 className="hub-fiscal__issue-section-title">
              <Receipt size={16} strokeWidth={1.8} aria-hidden />
              Prévia dos documentos
            </h3>
            {planBusy ? (
              <p className="hub-fiscal__muted-note">Calculando prévia…</p>
            ) : planError ? (
              <p className="hub-fiscal__config-hint" role="status">
                <AlertTriangle size={14} aria-hidden />
                {planError}
              </p>
            ) : plan ? (
              <div className="hub-fiscal__snapshot-card">
                <p className="hub-fiscal__snapshot-card-title">
                  {plan.totals.nfse_count} NFS-e · {plan.totals.nfce_count} NFC-e
                  {plan.totals.blocked_count > 0 ? ` · ${plan.totals.blocked_count} item(ns) pendente(s)` : ''}
                </p>
                <ul className="hub-fiscal__issue-summary">
                  {plan.documents.map((d, i) => (
                    <li key={d.key}>
                      <span>
                        {fiscalModelLabel(d.model)} {i + 1} · {d.item_keys.length} item(ns)
                      </span>
                      <strong>{formatFiscalCents(d.total_net_cents)}</strong>
                    </li>
                  ))}
                  <li>
                    <span>Total líquido</span>
                    <strong>{formatFiscalCents(plan.totals.total_net_cents)}</strong>
                  </li>
                </ul>
                {!plan.conservation_ok ? (
                  <p className="hub-fiscal__config-hint" role="status">
                    <AlertTriangle size={14} aria-hidden />
                    A soma dos documentos não confere com os itens. A emissão fica bloqueada.
                  </p>
                ) : null}
                {mode === 'homolog' && plan.totals.nfce_count > 0 ? (
                  <p className="hub-fiscal__config-hint" role="status">
                    <AlertTriangle size={14} aria-hidden />
                    Há itens que geram NFC-e, que ainda não é transmitida. Remova-os ou use a simulação.
                  </p>
                ) : null}
                {nfceDoc && mode === 'sim' ? (
                  <div className="hub-clientes__field" style={{ marginTop: 8 }}>
                    <label className="hub-clientes__label" htmlFor="fiscal-issue-payment">
                      Forma de pagamento da NFC-e ({formatFiscalCents(nfceDoc.total_net_cents)})
                    </label>
                    <select
                      id="fiscal-issue-payment"
                      className="hub-clientes__input"
                      value={paymentMethod}
                      onChange={(e) => setPaymentMethod(e.target.value as HubFiscalPaymentMethod)}
                    >
                      {PAYMENT_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : null}
                <p className="hub-fiscal__muted-note">
                  Itens com a mesma tributação e o mesmo tomador entram no mesmo documento.
                </p>
              </div>
            ) : (
              <p className="hub-fiscal__muted-note">
                Selecione unidade, cliente e itens válidos para ver os documentos previstos.
              </p>
            )}
          </section>

          {error ? (
            <p className="hub-fiscal__form-error" role="alert">
              {error}
            </p>
          ) : null}

          {simResult ? (
            <div className="hub-fiscal__homolog-result" role="status">
              <p className="hub-fiscal__list-item-title">Simulação concluída · {simResult.documents.length} documento(s)</p>
              <p className="hub-fiscal__list-item-sub">
                Nada foi registrado; a numeração mostrada é só uma prévia.
              </p>
              <ul className="hub-fiscal__result-meta">
                {simResult.documents.map((d) => (
                  <li key={d.plan_key}>
                    <span>
                      {fiscalModelLabel(d.model)} nº {d.preview_number} · {formatFiscalCents(d.total_net_cents)}
                    </span>
                    {d.accessKey ? <code>{d.accessKey}</code> : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {issueResult ? (
            <div className="hub-fiscal__homolog-result" role="status">
              <p className="hub-fiscal__list-item-title">
                {issueResult.replayed ? 'Pedido já registrado' : 'Pedido enviado'} ·{' '}
                {issueResult.documents.length} documento(s)
              </p>
              <ul className="hub-fiscal__list">{issueResult.documents.map(renderOutcome)}</ul>
              <p className="hub-fiscal__list-item-sub">
                Acompanhe e retome documentos pendentes em{' '}
                <Link to="/hub/fiscal/documentos" className="hub-fiscal__link">
                  Documentos fiscais
                </Link>
                .
              </p>
            </div>
          ) : null}
        </form>
      )}
    </HubSidePanel>
  );
};

export default HubFiscalIssueDrawer;
