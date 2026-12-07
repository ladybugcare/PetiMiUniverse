import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  Building2,
  Loader2,
  Package,
  Receipt,
  Sparkles,
  User,
} from 'lucide-react';
import { getStoredClinicId } from '@petimi/web-core';
import {
  hubFiscalApi,
  isHubFiscalApiUnavailable,
  type HubFiscalCatalogTaxResolveResponse,
  type HubFiscalEmitter,
  type HubFiscalNfseHomologSimResponse,
} from '../../api/hubFiscalApi';
import { hubGuardiansApi, type HubGuardian } from '../../api/hubGuardiansApi';
import { hubInventoryApi, type HubInventoryItem } from '../../api/hubInventoryApi';
import { hubServiceTypesApi, type HubServiceType } from '../../api/hubServiceTypesApi';
import { HubSidePanel } from '../../components/HubSidePanel';
import { HubBrTaxIdInput } from '../../components/HubBrTaxIdInput';
import { HubSearchableCombobox, type HubComboboxOption } from '../../components/HubSearchableCombobox';
import { formatBrTaxIdDisplay } from '../../utils/formatBrTaxId';
import { digitsOnly, formatFiscalCnpj } from './fiscalUiLabels';
import HubFiscalCatalogBindingBlock from './HubFiscalCatalogBindingBlock';
import '../clientes/clientes.css';

export type FiscalIssueMode =
  | 'nfse_sim'
  | 'nfse_homolog'
  | 'nfce_sim'
  | 'nfse_sim_avulso'
  | 'nfce_sim_avulso';

type Props = {
  open: boolean;
  onClose: () => void;
  onIssued?: () => void;
};

type AvulsoNfseForm = {
  cnpj: string;
  im: string;
  x_nome: string;
  c_mun: string;
  x_mun: string;
  c_trib_nac: string;
  x_desc_serv: string;
  v_serv: string;
  tomador_cpf: string;
  tomador_nome: string;
};

const EMPTY_AVULSO: AvulsoNfseForm = {
  cnpj: '',
  im: '',
  x_nome: '',
  c_mun: '',
  x_mun: '',
  c_trib_nac: '',
  x_desc_serv: '',
  v_serv: '',
  tomador_cpf: '',
  tomador_nome: '',
};

const PRIMARY_MODES: FiscalIssueMode[] = ['nfse_sim', 'nfse_homolog', 'nfce_sim'];
const AVULSO_MODES: FiscalIssueMode[] = ['nfse_sim_avulso', 'nfce_sim_avulso'];

const MODE_COPY: Record<
  FiscalIssueMode,
  { title: string; blurb: string; submit: string; tone: 'sim' | 'homolog' | 'draft' | 'avulso' }
> = {
  nfse_sim: {
    title: 'NFS-e · simulação com cadastros',
    blurb:
      'Reutiliza emitente, unidade, cliente e serviço já cadastrados. Não envia à prefeitura e não aparece na lista de documentos.',
    submit: 'Emitir simulação',
    tone: 'sim',
  },
  nfse_homolog: {
    title: 'NFS-e · homologação governamental',
    blurb:
      'Envia à SEFIN em homologação com emitente vinculado à unidade e dados do catálogo. Não é produção.',
    submit: 'Emitir em homologação',
    tone: 'homolog',
  },
  nfce_sim: {
    title: 'NFC-e · rascunho com produtos',
    blurb:
      'Monta rascunho reutilizando emitente e produto do inventário. Transmissão SEFAZ ainda não liberada.',
    submit: 'Gerar rascunho',
    tone: 'draft',
  },
  nfse_sim_avulso: {
    title: 'NFS-e · teste avulso',
    blurb:
      'Campos livres só para teste técnico. Não reutiliza catálogo e não substitui a emissão com cadastros.',
    submit: 'Emitir simulação avulsa',
    tone: 'avulso',
  },
  nfce_sim_avulso: {
    title: 'NFC-e · teste avulso',
    blurb:
      'Rascunho técnico com placeholders explícitos. Use a emissão com produtos para dados reais do cadastro.',
    submit: 'Gerar rascunho avulso',
    tone: 'avulso',
  },
};

function moneyFromNumber(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '';
  return n.toFixed(2).replace('.', ',');
}

function parseMoneyToNumber(raw: string): number {
  const n = Number(String(raw).trim().replace(/\./g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : NaN;
}

const HubFiscalIssueDrawer: React.FC<Props> = ({ open, onClose, onIssued }) => {
  const clinicId = getStoredClinicId();
  const [step, setStep] = useState<'pick' | 'form'>('pick');
  const [mode, setMode] = useState<FiscalIssueMode | null>(null);

  const [emitters, setEmitters] = useState<HubFiscalEmitter[]>([]);
  const [unitNameById, setUnitNameById] = useState<Record<string, string>>({});
  const [emitterId, setEmitterId] = useState('');
  const [unitId, setUnitId] = useState('');

  const [guardians, setGuardians] = useState<HubGuardian[]>([]);
  const [tomadorMode, setTomadorMode] = useState<'catalog' | 'avulso'>('catalog');
  const [guardianId, setGuardianId] = useState('');
  const [tomadorCpf, setTomadorCpf] = useState('');
  const [tomadorNome, setTomadorNome] = useState('');

  const [services, setServices] = useState<HubServiceType[]>([]);
  const [serviceTypeId, setServiceTypeId] = useState('');
  const [serviceDesc, setServiceDesc] = useState('');
  const [serviceValue, setServiceValue] = useState('');

  const [products, setProducts] = useState<HubInventoryItem[]>([]);
  const [productId, setProductId] = useState('');
  const [productDesc, setProductDesc] = useState('');
  const [productValue, setProductValue] = useState('');

  const [taxResolve, setTaxResolve] = useState<HubFiscalCatalogTaxResolveResponse | null>(null);
  const [taxBusy, setTaxBusy] = useState(false);
  const [showTaxConfig, setShowTaxConfig] = useState(false);
  const [taxRefreshKey, setTaxRefreshKey] = useState(0);

  const [avulsoForm, setAvulsoForm] = useState<AvulsoNfseForm>(EMPTY_AVULSO);
  const [nfceAvulsoValue, setNfceAvulsoValue] = useState('');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [simResult, setSimResult] = useState<HubFiscalNfseHomologSimResponse | null>(null);
  const [nfceResult, setNfceResult] = useState<Record<string, unknown> | null>(null);
  const [liveOk, setLiveOk] = useState<string | null>(null);

  const isCatalogMode = mode === 'nfse_sim' || mode === 'nfse_homolog' || mode === 'nfce_sim';
  const isNfseCatalog = mode === 'nfse_sim' || mode === 'nfse_homolog';
  const isNfceCatalog = mode === 'nfce_sim';

  useEffect(() => {
    if (!open) return;
    setStep('pick');
    setMode(null);
    setError(null);
    setShowTaxConfig(false);
    setSimResult(null);
    setNfceResult(null);
    setLiveOk(null);
    setEmitterId('');
    setUnitId('');
    setGuardianId('');
    setTomadorMode('catalog');
    setTomadorCpf('');
    setTomadorNome('');
    setServiceTypeId('');
    setServiceDesc('');
    setServiceValue('');
    setProductId('');
    setProductDesc('');
    setProductValue('');
    setTaxResolve(null);
    setAvulsoForm(EMPTY_AVULSO);
    setNfceAvulsoValue('');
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
        // Catálogo de itens comercializáveis (produto/medicamento/vacina) — sem criar cadastro paralelo.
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

  const eligibleEmitters = useMemo(() => {
    if (mode === 'nfse_homolog') {
      return emitters.filter((e) => e.homologation_ready && (e.unit_links?.length ?? 0) > 0);
    }
    if (isCatalogMode) {
      return emitters.filter((e) => (e.unit_links?.length ?? 0) > 0);
    }
    return emitters;
  }, [emitters, mode, isCatalogMode]);

  const selected = eligibleEmitters.find((e) => e.id === emitterId) ?? null;
  const unitOptions = selected?.unit_links ?? [];

  const unitLabel = (unitIdValue: string, fallbackName?: string | null) =>
    fallbackName?.trim() ||
    unitNameById[unitIdValue]?.trim() ||
    `Unidade ${unitIdValue.slice(0, 8)}`;

  const emitterOptions = useMemo((): HubComboboxOption[] => {
    return eligibleEmitters.map((em) => ({
      value: em.id,
      label: `${em.legal_name} · ${formatFiscalCnpj(em.cnpj)}`,
      searchText: `${em.legal_name} ${em.cnpj} ${em.im ?? ''} ${em.x_mun ?? ''}`,
    }));
  }, [eligibleEmitters]);

  const unitComboOptions = useMemo((): HubComboboxOption[] => {
    return unitOptions.map((l) => ({
      value: l.unit_id,
      label: unitLabel(l.unit_id, l.unit_name),
      searchText: `${l.unit_name ?? ''} ${l.unit_id}`,
    }));
  }, [unitOptions, unitNameById]);

  useEffect(() => {
    if (!isCatalogMode || !mode) return;
    if (eligibleEmitters.length === 1) {
      setEmitterId(eligibleEmitters[0].id);
    }
  }, [eligibleEmitters, isCatalogMode, mode]);

  useEffect(() => {
    if (!selected) {
      setUnitId('');
      return;
    }
    const links = selected.unit_links ?? [];
    if (links.length === 1) {
      setUnitId(links[0].unit_id);
    } else if (!links.some((l) => l.unit_id === unitId)) {
      setUnitId('');
    }
  }, [selected, unitId]);

  useEffect(() => {
    if (tomadorMode !== 'catalog' || !guardianId) return;
    const g = guardians.find((x) => x.id === guardianId);
    if (!g) return;
    setTomadorNome(g.full_name);
    setTomadorCpf(g.tax_id ? digitsOnly(g.tax_id) : '');
  }, [guardianId, guardians, tomadorMode]);

  useEffect(() => {
    if (!serviceTypeId) return;
    const svc = services.find((s) => s.id === serviceTypeId);
    if (!svc) return;
    setServiceDesc((svc.description?.trim() || svc.name).trim());
    setServiceValue(moneyFromNumber(svc.sale_amount));
  }, [serviceTypeId, services]);

  useEffect(() => {
    if (!productId) return;
    const item = products.find((p) => p.id === productId);
    if (!item) return;
    setProductDesc(item.name);
    setProductValue(moneyFromNumber(item.sale_amount));
  }, [productId, products]);

  useEffect(() => {
    if (!clinicId || !emitterId || !isCatalogMode) {
      setTaxResolve(null);
      return;
    }
    const targetService = isNfseCatalog ? serviceTypeId : '';
    const targetProduct = isNfceCatalog ? productId : '';
    if (!targetService && !targetProduct) {
      setTaxResolve(null);
      return;
    }
    let cancelled = false;
    setTaxBusy(true);
    hubFiscalApi
      .resolveCatalogTax(clinicId, {
        emitterId,
        hubServiceTypeId: targetService || undefined,
        hubInventoryItemId: targetProduct || undefined,
      })
      .then((r) => {
        if (!cancelled) setTaxResolve(r);
      })
      .catch((e) => {
        if (cancelled) return;
        setTaxResolve({
          clinic_id: clinicId,
          emitter_id: emitterId,
          outcome: 'tables_unavailable',
          guidance:
            e instanceof Error
              ? e.message
              : 'Não foi possível consultar o perfil tributário. Configure-o antes de emitir.',
          fatia_5_operational_integration: false,
          resolution_origin: null,
          hub_service_group_id: null,
          binding_mode: null,
          profile: null,
          version: null,
        });
      })
      .finally(() => {
        if (!cancelled) setTaxBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    clinicId,
    emitterId,
    serviceTypeId,
    productId,
    isCatalogMode,
    isNfseCatalog,
    isNfceCatalog,
    taxRefreshKey,
  ]);

  const guardianOptions = useMemo((): HubComboboxOption[] => {
    return guardians.map((g) => ({
      value: g.id,
      label: g.full_name,
      searchText: `${g.tax_id ?? ''} ${g.phone ?? ''} ${g.email ?? ''}`,
    }));
  }, [guardians]);

  const serviceOptions = useMemo((): HubComboboxOption[] => {
    return services.map((s) => ({
      value: s.id,
      label: s.name,
      searchText: `${s.code} ${s.service_group} ${s.description ?? ''}`,
    }));
  }, [services]);

  const productOptions = useMemo((): HubComboboxOption[] => {
    return products.map((p) => ({
      value: p.id,
      label: p.name,
      searchText: `${p.store_sku ?? ''} ${p.ean ?? ''} ${p.description ?? ''}`,
    }));
  }, [products]);

  const taxReady = taxResolve?.outcome === 'ready';
  const taxGuidance = taxResolve && taxResolve.outcome !== 'ready' ? taxResolve.guidance : null;

  const missingEmitterFields: string[] = [];
  if (selected) {
    if (!digitsOnly(selected.cnpj)) missingEmitterFields.push('CNPJ');
    if (isNfseCatalog && !(selected.im ?? '').trim()) missingEmitterFields.push('Inscrição municipal (IM)');
    if (!(selected.legal_name ?? '').trim()) missingEmitterFields.push('Razão social');
    if (digitsOnly(selected.c_mun ?? '').length !== 7) missingEmitterFields.push('Código IBGE do município');
    if (isNfceCatalog && !digitsOnly(selected.ie ?? '')) missingEmitterFields.push('Inscrição estadual (IE)');
  }

  const canSubmitCatalog = (() => {
    if (!isCatalogMode || !selected || !unitId) return false;
    if (missingEmitterFields.length > 0) return false;
    if (!taxReady) return false;
    if (isNfseCatalog) {
      if (tomadorMode === 'catalog' && (!guardianId || !digitsOnly(tomadorCpf) || !tomadorNome.trim())) {
        return false;
      }
      if (tomadorMode === 'avulso' && (!digitsOnly(tomadorCpf) || !tomadorNome.trim())) return false;
      if (!serviceTypeId || !serviceDesc.trim() || !(parseMoneyToNumber(serviceValue) > 0)) return false;
      if (!(taxResolve?.version?.c_trib_nac ?? '').trim()) return false;
    }
    if (isNfceCatalog) {
      if (!productId || !productDesc.trim() || !(parseMoneyToNumber(productValue) > 0)) return false;
      const v = taxResolve?.version;
      if (!v?.ncm || !v?.cfop || !v?.csosn) return false;
    }
    return true;
  })();

  const pickMode = (next: FiscalIssueMode) => {
    setMode(next);
    setStep('form');
    setError(null);
    setSimResult(null);
    setNfceResult(null);
    setLiveOk(null);
    setEmitterId('');
    setUnitId('');
  };

  const onAvulsoChange =
    (key: keyof AvulsoNfseForm) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      setAvulsoForm((prev) => ({ ...prev, [key]: e.target.value }));
    };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!clinicId || !mode) return;
    setBusy(true);
    setError(null);
    setSimResult(null);
    setNfceResult(null);
    setLiveOk(null);
    try {
      if (mode === 'nfse_sim_avulso') {
        const issued = await hubFiscalApi.issueNfseHomologSim(clinicId, {
          cnpj: digitsOnly(avulsoForm.cnpj),
          im: avulsoForm.im || undefined,
          x_nome: avulsoForm.x_nome.trim(),
          c_mun: digitsOnly(avulsoForm.c_mun),
          x_mun: avulsoForm.x_mun.trim() || undefined,
          c_trib_nac: avulsoForm.c_trib_nac.trim(),
          x_desc_serv: avulsoForm.x_desc_serv.trim(),
          v_serv: avulsoForm.v_serv.trim(),
          tomador_cpf: digitsOnly(avulsoForm.tomador_cpf),
          tomador_nome: avulsoForm.tomador_nome.trim(),
        });
        setSimResult(issued);
      } else if (mode === 'nfce_sim_avulso') {
        const cents = Math.round(parseMoneyToNumber(nfceAvulsoValue) * 100);
        const ie = digitsOnly(avulsoForm.im);
        if (!ie) {
          setError('Informe a Inscrição Estadual (IE) do emitente de teste.');
          setBusy(false);
          return;
        }
        if (!(Number.isFinite(cents) && cents > 0)) {
          setError('Informe o valor do item.');
          setBusy(false);
          return;
        }
        const res = await hubFiscalApi.issueNfceHomologSim(clinicId, {
          cnpj: digitsOnly(avulsoForm.cnpj),
          ie,
          c_mun: digitsOnly(avulsoForm.c_mun),
          v_item_cents: cents,
          x_prod: avulsoForm.x_desc_serv.trim() || undefined,
          allow_accounting_placeholders: true,
          include_contingency: true,
        });
        setNfceResult(res);
      } else if (mode === 'nfse_sim' || mode === 'nfse_homolog') {
        if (!selected || !unitId || !taxReady || !taxResolve?.version?.c_trib_nac) {
          setError(
            taxGuidance ??
              'Selecione emitente, unidade e serviço com perfil tributário aprovado antes de emitir.',
          );
          setBusy(false);
          return;
        }
        const payload = {
          cnpj: digitsOnly(selected.cnpj),
          im: selected.im ?? undefined,
          x_nome: selected.legal_name,
          c_mun: digitsOnly(selected.c_mun),
          x_mun: selected.x_mun ?? undefined,
          c_trib_nac: taxResolve.version.c_trib_nac.trim(),
          x_desc_serv: serviceDesc.trim(),
          v_serv: serviceValue.trim(),
          tomador_cpf: digitsOnly(tomadorCpf),
          tomador_nome: tomadorNome.trim(),
          unit_id: unitId,
          hub_service_type_id: serviceTypeId || undefined,
        };
        if (mode === 'nfse_sim') {
          const issued = await hubFiscalApi.issueNfseHomologSim(clinicId, payload);
          setSimResult(issued);
        } else {
          const res = await hubFiscalApi.issueNfseHomolog(clinicId, {
            emitter_id: selected.id,
            unit_id: unitId,
            ...payload,
          });
          const docId = res.document?.id ?? '—';
          setLiveOk(`NFS-e enviada em homologação. Documento registrado: ${String(docId).slice(0, 8)}…`);
          onIssued?.();
        }
      } else if (mode === 'nfce_sim') {
        if (!selected || !unitId || !taxReady || !taxResolve?.version) {
          setError(
            taxGuidance ??
              'Selecione emitente, unidade e produto com perfil tributário aprovado antes de gerar o rascunho.',
          );
          setBusy(false);
          return;
        }
        const ie = digitsOnly(selected.ie ?? '');
        if (!ie) {
          setError(
            'O emitente não tem Inscrição Estadual (IE) cadastrada. Complete o cadastro do emitente — sem valor fictício.',
          );
          setBusy(false);
          return;
        }
        const v = taxResolve.version;
        if (!v.ncm || !v.cfop || !v.csosn) {
          setError(
            'Perfil do produto sem NCM/CFOP/CSOSN válidos. Configure o perfil tributário antes de continuar.',
          );
          setBusy(false);
          return;
        }
        const cents = Math.round(parseMoneyToNumber(productValue) * 100);
        const item = products.find((p) => p.id === productId);
        const res = await hubFiscalApi.issueNfceHomologSim(clinicId, {
          cnpj: digitsOnly(selected.cnpj),
          ie,
          c_mun: digitsOnly(selected.c_mun),
          v_item_cents: cents,
          x_prod: productDesc.trim(),
          c_prod: item?.store_sku || item?.id.slice(0, 20) || productId.slice(0, 20),
          ncm: v.ncm,
          cfop: v.cfop,
          csosn: v.csosn,
          allow_accounting_placeholders: false,
          include_contingency: true,
        });
        setNfceResult(res);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível concluir a emissão.');
    } finally {
      setBusy(false);
    }
  };

  const copy = mode ? MODE_COPY[mode] : null;
  const selectedUnitName = unitId
    ? unitLabel(unitId, unitOptions.find((l) => l.unit_id === unitId)?.unit_name)
    : '';

  const selectedGuardian = guardians.find((g) => g.id === guardianId) ?? null;

  return (
    <HubSidePanel
      open={open}
      onClose={onClose}
      title="Emitir documento"
      subtitle="Reutiliza cadastros existentes. Produção e Fatia 5 (financeiro/estoque) permanecem bloqueadas."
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
              disabled={busy || !clinicId || (isCatalogMode && !canSubmitCatalog)}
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
            Preferência: emitir com cadastros já existentes (somente leitura). Testes avulsos ficam em
            área separada.
          </p>
          {PRIMARY_MODES.map((key) => {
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
          <div className="hub-fiscal__issue-avulso-block">
            <p className="hub-fiscal__issue-avulso-label">Área de teste avulso</p>
            <p className="hub-fiscal__card-desc">
              Campos livres para homologação técnica. Não alteram cadastros e não inventam perfil
              tributário no fluxo principal.
            </p>
            {AVULSO_MODES.map((key) => {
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
          </div>
        </div>
      ) : (
        <form id="hub-fiscal-issue-form" className="hub-fiscal__homolog-form" onSubmit={submit}>
          {copy ? (
            <div className={`hub-fiscal__mode-banner hub-fiscal__mode-banner--${copy.tone}`}>
              <strong>{copy.title}</strong>
              <p>{copy.blurb}</p>
            </div>
          ) : null}

          {isCatalogMode ? (
            <>
              <section className="hub-fiscal__issue-section">
                <h3 className="hub-fiscal__issue-section-title">
                  <Building2 size={16} strokeWidth={1.8} aria-hidden />
                  Estabelecimento
                </h3>
                <div className="hub-clientes__field">
                  <label className="hub-clientes__label" htmlFor="fiscal-issue-emitter">
                    Emitente fiscal
                  </label>
                  <HubSearchableCombobox
                    id="fiscal-issue-emitter"
                    options={emitterOptions}
                    value={emitterId}
                    onChange={setEmitterId}
                    placeholder={
                      eligibleEmitters.length === 0
                        ? mode === 'nfse_homolog'
                          ? 'Nenhum emitente pronto com unidade'
                          : 'Nenhum emitente vinculado — configure no Onboarding'
                        : 'Buscar emitente…'
                    }
                    searchPlaceholder="Razão social ou CNPJ"
                    ariaLabel="Emitente fiscal"
                    triggerIcon={<Building2 size={18} strokeWidth={2} aria-hidden />}
                    clearable={eligibleEmitters.length > 1}
                  />
                </div>
                <div className="hub-clientes__field">
                  <label className="hub-clientes__label" htmlFor="fiscal-issue-unit">
                    Unidade
                  </label>
                  <HubSearchableCombobox
                    id="fiscal-issue-unit"
                    options={unitComboOptions}
                    value={unitId}
                    onChange={setUnitId}
                    placeholder={
                      !selected
                        ? 'Selecione o emitente primeiro'
                        : unitOptions.length === 0
                          ? 'Nenhuma unidade vinculada'
                          : 'Buscar unidade…'
                    }
                    searchPlaceholder="Nome da unidade"
                    ariaLabel="Unidade"
                    disabled={!selected}
                    clearable={unitOptions.length > 1}
                  />
                </div>
                {selected ? (
                  <div className="hub-fiscal__snapshot-card" aria-label="Dados do emitente">
                    <p className="hub-fiscal__snapshot-card-title">Dados do cadastro (somente leitura)</p>
                    <dl className="hub-fiscal__issue-readonly">
                      <div>
                        <dt>CNPJ</dt>
                        <dd>{formatFiscalCnpj(selected.cnpj)}</dd>
                      </div>
                      <div>
                        <dt>IM</dt>
                        <dd>{selected.im?.trim() || '—'}</dd>
                      </div>
                      {isNfceCatalog ? (
                        <div>
                          <dt>IE</dt>
                          <dd>{selected.ie?.trim() || '—'}</dd>
                        </div>
                      ) : null}
                      <div>
                        <dt>Razão social</dt>
                        <dd>{selected.legal_name}</dd>
                      </div>
                      <div>
                        <dt>Município</dt>
                        <dd>{selected.x_mun?.trim() || '—'}</dd>
                      </div>
                      <div>
                        <dt>IBGE</dt>
                        <dd>{selected.c_mun || '—'}</dd>
                      </div>
                    </dl>
                  </div>
                ) : null}
                {missingEmitterFields.length > 0 ? (
                  <p className="hub-fiscal__config-hint" role="status">
                    <AlertTriangle size={14} aria-hidden />
                    Cadastro do emitente incompleto ({missingEmitterFields.join(', ')}).{' '}
                    <Link to="/hub/fiscal/onboarding" className="hub-fiscal__link">
                      Abrir onboarding
                    </Link>{' '}
                    e use <strong>Completar cadastro</strong> no emitente — a emissão não inventa
                    esses dados.
                  </p>
                ) : null}
              </section>

              {isNfseCatalog ? (
                <section className="hub-fiscal__issue-section">
                  <h3 className="hub-fiscal__issue-section-title">
                    <User size={16} strokeWidth={1.8} aria-hidden />
                    Cliente
                  </h3>
                  <div className="hub-fiscal__issue-tomador-toggle" role="group" aria-label="Origem do tomador">
                    <button
                      type="button"
                      className={
                        tomadorMode === 'catalog'
                          ? 'hub-fiscal__chip hub-fiscal__chip--on'
                          : 'hub-fiscal__chip'
                      }
                      onClick={() => setTomadorMode('catalog')}
                    >
                      Buscar tutor/cliente
                    </button>
                    <button
                      type="button"
                      className={
                        tomadorMode === 'avulso'
                          ? 'hub-fiscal__chip hub-fiscal__chip--on'
                          : 'hub-fiscal__chip'
                      }
                      onClick={() => {
                        setTomadorMode('avulso');
                        setGuardianId('');
                        setTomadorCpf('');
                        setTomadorNome('');
                      }}
                    >
                      Tomador avulso
                    </button>
                  </div>
                  {tomadorMode === 'catalog' ? (
                    <>
                      <div className="hub-clientes__field">
                        <label className="hub-clientes__label" htmlFor="fiscal-issue-guardian">
                          Tutor / cliente
                        </label>
                        <HubSearchableCombobox
                          id="fiscal-issue-guardian"
                          options={guardianOptions}
                          value={guardianId}
                          onChange={setGuardianId}
                          placeholder="Buscar por nome ou CPF…"
                          searchPlaceholder="Nome, telefone ou CPF"
                          ariaLabel="Tutor ou cliente"
                          triggerIcon={<User size={18} strokeWidth={2} aria-hidden />}
                          enterCommitsUniqueMatch={false}
                        />
                      </div>
                      {selectedGuardian ? (
                        <div className="hub-fiscal__snapshot-card" aria-label="Dados do tomador">
                          <p className="hub-fiscal__snapshot-card-title">Tomador (cadastro)</p>
                          <dl className="hub-fiscal__issue-readonly">
                            <div>
                              <dt>Nome</dt>
                              <dd>{tomadorNome || '—'}</dd>
                            </div>
                            <div>
                              <dt>CPF / CNPJ</dt>
                              <dd>
                                {tomadorCpf
                                  ? formatBrTaxIdDisplay(tomadorCpf)
                                  : '—'}
                              </dd>
                            </div>
                          </dl>
                        </div>
                      ) : (
                        <p className="hub-fiscal__muted-note">
                          Selecione um tutor para preencher o tomador automaticamente.
                        </p>
                      )}
                      {guardianId && !digitsOnly(tomadorCpf) ? (
                        <p className="hub-fiscal__config-hint" role="status">
                          <AlertTriangle size={14} aria-hidden />
                          Este tutor/cliente não tem CPF/CNPJ no cadastro. Complete a ficha ou use
                          tomador avulso — a emissão não inventa documento.
                        </p>
                      ) : null}
                    </>
                  ) : (
                    <div className="hub-fiscal__issue-fields-grid">
                      <div className="hub-clientes__field">
                        <label className="hub-clientes__label" htmlFor="fiscal-issue-tomador-cpf">
                          CPF do tomador
                        </label>
                        <HubBrTaxIdInput
                          id="fiscal-issue-tomador-cpf"
                          className="hub-clientes__input"
                          mode="cpf"
                          value={tomadorCpf}
                          onChange={setTomadorCpf}
                          required
                        />
                      </div>
                      <div className="hub-clientes__field">
                        <label className="hub-clientes__label" htmlFor="fiscal-issue-tomador-nome">
                          Nome do tomador
                        </label>
                        <input
                          id="fiscal-issue-tomador-nome"
                          className="hub-clientes__input"
                          value={tomadorNome}
                          onChange={(e) => setTomadorNome(e.target.value)}
                          required
                          autoComplete="off"
                        />
                      </div>
                    </div>
                  )}
                </section>
              ) : null}

              {isNfseCatalog ? (
                <section className="hub-fiscal__issue-section">
                  <h3 className="hub-fiscal__issue-section-title">
                    <Sparkles size={16} strokeWidth={1.8} aria-hidden />
                    Serviço
                  </h3>
                  <div className="hub-clientes__field">
                    <label className="hub-clientes__label" htmlFor="fiscal-issue-service">
                      Serviço do catálogo
                    </label>
                    <HubSearchableCombobox
                      id="fiscal-issue-service"
                      options={serviceOptions}
                      value={serviceTypeId}
                      onChange={setServiceTypeId}
                      placeholder="Buscar serviço…"
                      searchPlaceholder="Nome ou código"
                      ariaLabel="Serviço"
                      triggerIcon={<Sparkles size={18} strokeWidth={2} aria-hidden />}
                    />
                  </div>
                  {serviceTypeId ? (
                    <div className="hub-fiscal__issue-fields-grid">
                      <div className="hub-clientes__field hub-fiscal__issue-field-span2">
                        <label className="hub-clientes__label" htmlFor="fiscal-issue-service-desc">
                          Descrição (snapshot da emissão)
                        </label>
                        <textarea
                          id="fiscal-issue-service-desc"
                          className="hub-clientes__input"
                          value={serviceDesc}
                          onChange={(e) => setServiceDesc(e.target.value)}
                          required
                          rows={2}
                        />
                      </div>
                      <div className="hub-clientes__field">
                        <label className="hub-clientes__label" htmlFor="fiscal-issue-service-value">
                          Valor (R$)
                        </label>
                        <input
                          id="fiscal-issue-service-value"
                          className="hub-clientes__input"
                          value={serviceValue}
                          onChange={(e) => setServiceValue(e.target.value)}
                          required
                          inputMode="decimal"
                          placeholder="0,00"
                        />
                      </div>
                    </div>
                  ) : (
                    <p className="hub-fiscal__muted-note">
                      Escolha um serviço para preencher descrição e valor do catálogo.
                    </p>
                  )}
                  <p className="hub-fiscal__muted-note">
                    Alterar descrição/valor aqui só afeta o snapshot desta emissão — o catálogo original
                    não é modificado.
                  </p>
                </section>
              ) : null}

              {isNfceCatalog ? (
                <section className="hub-fiscal__issue-section">
                  <h3 className="hub-fiscal__issue-section-title">
                    <Package size={16} strokeWidth={1.8} aria-hidden />
                    Produto
                  </h3>
                  <div className="hub-clientes__field">
                    <label className="hub-clientes__label" htmlFor="fiscal-issue-product">
                      Produto do inventário
                    </label>
                    <HubSearchableCombobox
                      id="fiscal-issue-product"
                      options={productOptions}
                      value={productId}
                      onChange={setProductId}
                      placeholder="Buscar produto…"
                      searchPlaceholder="Nome, SKU ou EAN"
                      ariaLabel="Produto"
                      triggerIcon={<Package size={18} strokeWidth={2} aria-hidden />}
                    />
                  </div>
                  {productId ? (
                    <div className="hub-fiscal__issue-fields-grid">
                      <div className="hub-clientes__field hub-fiscal__issue-field-span2">
                        <label className="hub-clientes__label" htmlFor="fiscal-issue-product-desc">
                          Descrição (snapshot)
                        </label>
                        <input
                          id="fiscal-issue-product-desc"
                          className="hub-clientes__input"
                          value={productDesc}
                          onChange={(e) => setProductDesc(e.target.value)}
                          required
                        />
                      </div>
                      <div className="hub-clientes__field">
                        <label className="hub-clientes__label" htmlFor="fiscal-issue-product-value">
                          Valor (R$)
                        </label>
                        <input
                          id="fiscal-issue-product-value"
                          className="hub-clientes__input"
                          value={productValue}
                          onChange={(e) => setProductValue(e.target.value)}
                          required
                          inputMode="decimal"
                        />
                      </div>
                    </div>
                  ) : (
                    <p className="hub-fiscal__muted-note">
                      Escolha um item do inventário para preencher o rascunho.
                    </p>
                  )}
                  <p className="hub-fiscal__muted-note">
                    Somente leitura do inventário. Sem baixa de estoque (Fatia 5 bloqueada).
                  </p>
                </section>
              ) : null}

              <section className="hub-fiscal__issue-section">
                <h3 className="hub-fiscal__issue-section-title">
                  <Receipt size={16} strokeWidth={1.8} aria-hidden />
                  Informações tributárias
                </h3>
                {taxBusy ? (
                  <p className="hub-fiscal__muted-note">Consultando perfil tributário…</p>
                ) : taxReady && taxResolve?.version ? (
                  <div className="hub-fiscal__snapshot-card">
                    <p className="hub-fiscal__snapshot-card-title">Perfil aprovado (somente leitura)</p>
                    <dl className="hub-fiscal__issue-readonly">
                      <div>
                        <dt>Perfil</dt>
                        <dd>
                          {taxResolve.profile?.name} ({taxResolve.profile?.code})
                        </dd>
                      </div>
                      <div>
                        <dt>Origem</dt>
                        <dd>
                          {taxResolve.resolution_origin === 'service_group_default'
                            ? 'Padrão do grupo (herança)'
                            : taxResolve.resolution_origin === 'service_specific'
                              ? 'Vínculo específico do serviço'
                              : taxResolve.resolution_origin === 'inventory_item'
                                ? 'Vínculo do produto'
                                : taxResolve.resolution_origin ?? '—'}
                        </dd>
                      </div>
                      {isNfseCatalog ? (
                        <div>
                          <dt>cTribNac</dt>
                          <dd>{taxResolve.version.c_trib_nac}</dd>
                        </div>
                      ) : (
                        <>
                          <div>
                            <dt>NCM</dt>
                            <dd>{taxResolve.version.ncm}</dd>
                          </div>
                          <div>
                            <dt>CFOP</dt>
                            <dd>{taxResolve.version.cfop}</dd>
                          </div>
                          <div>
                            <dt>CSOSN</dt>
                            <dd>{taxResolve.version.csosn}</dd>
                          </div>
                        </>
                      )}
                    </dl>
                  </div>
                ) : taxGuidance ? (
                  <div>
                    <p className="hub-fiscal__config-hint" role="status">
                      <AlertTriangle size={14} aria-hidden />
                      {taxGuidance}
                    </p>
                    {(isNfseCatalog ? serviceTypeId : productId) && clinicId && emitterId ? (
                      <div style={{ marginTop: '0.75rem' }}>
                        <button
                          type="button"
                          className="hub-fiscal__btn-primary"
                          onClick={() => setShowTaxConfig((v) => !v)}
                        >
                          {showTaxConfig ? 'Ocultar configuração' : 'Configurar tributação'}
                        </button>
                        {showTaxConfig ? (
                          <div className="hub-fiscal__snapshot-card" style={{ marginTop: '0.75rem' }}>
                            <HubFiscalCatalogBindingBlock
                              clinicId={clinicId}
                              kind={isNfceCatalog ? 'product' : 'service'}
                              targetId={isNfceCatalog ? productId : serviceTypeId}
                              emitterId={emitterId}
                              compact
                              onSaved={() => {
                                setTaxRefreshKey((k) => k + 1);
                                setShowTaxConfig(false);
                              }}
                            />
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <p className="hub-fiscal__muted-note">
                    Selecione {isNfceCatalog ? 'um produto' : 'um serviço'} para carregar o perfil
                    tributário vinculado.
                  </p>
                )}
              </section>

              <section className="hub-fiscal__issue-section">
                <h3 className="hub-fiscal__issue-section-title">Resumo da emissão</h3>
                <div className="hub-fiscal__snapshot-card hub-fiscal__snapshot-card--summary">
                  <ul className="hub-fiscal__issue-summary">
                    <li>
                      <span>Modo</span>
                      <strong>{copy?.title}</strong>
                    </li>
                    <li>
                      <span>Emitente</span>
                      <strong>{selected?.legal_name ?? '—'}</strong>
                    </li>
                    <li>
                      <span>Unidade</span>
                      <strong>{selectedUnitName || '—'}</strong>
                    </li>
                    {isNfseCatalog ? (
                      <>
                        <li>
                          <span>Tomador</span>
                          <strong>{tomadorNome || '—'}</strong>
                        </li>
                        <li>
                          <span>Serviço</span>
                          <strong>{serviceDesc || '—'}</strong>
                        </li>
                        <li>
                          <span>Valor</span>
                          <strong>{serviceValue ? `R$ ${serviceValue}` : '—'}</strong>
                        </li>
                      </>
                    ) : (
                      <>
                        <li>
                          <span>Produto</span>
                          <strong>{productDesc || '—'}</strong>
                        </li>
                        <li>
                          <span>Valor</span>
                          <strong>{productValue ? `R$ ${productValue}` : '—'}</strong>
                        </li>
                      </>
                    )}
                    <li>
                      <span>Fatia 5</span>
                      <strong>Bloqueada (sem financeiro/estoque/recebíveis)</strong>
                    </li>
                  </ul>
                </div>
              </section>
            </>
          ) : null}

          {mode === 'nfse_sim_avulso' ? (
            <div className="hub-fiscal__issue-fields-grid">
              <div className="hub-clientes__field">
                <label className="hub-clientes__label">CNPJ do prestador</label>
                <HubBrTaxIdInput
                  className="hub-clientes__input"
                  mode="cnpj"
                  value={avulsoForm.cnpj}
                  onChange={(v) => setAvulsoForm((f) => ({ ...f, cnpj: v }))}
                  required
                />
              </div>
              <div className="hub-clientes__field">
                <label className="hub-clientes__label">Inscrição municipal</label>
                <input
                  className="hub-clientes__input"
                  value={avulsoForm.im}
                  onChange={onAvulsoChange('im')}
                  autoComplete="off"
                />
              </div>
              <div className="hub-clientes__field hub-fiscal__issue-field-span2">
                <label className="hub-clientes__label">Razão social</label>
                <input
                  className="hub-clientes__input"
                  value={avulsoForm.x_nome}
                  onChange={onAvulsoChange('x_nome')}
                  required
                  autoComplete="off"
                />
              </div>
              <div className="hub-clientes__field">
                <label className="hub-clientes__label">Município (código IBGE)</label>
                <input
                  className="hub-clientes__input"
                  value={avulsoForm.c_mun}
                  onChange={onAvulsoChange('c_mun')}
                  required
                  inputMode="numeric"
                />
              </div>
              <div className="hub-clientes__field">
                <label className="hub-clientes__label">Nome do município</label>
                <input
                  className="hub-clientes__input"
                  value={avulsoForm.x_mun}
                  onChange={onAvulsoChange('x_mun')}
                />
              </div>
              <div className="hub-clientes__field">
                <label className="hub-clientes__label">Código tributário nacional</label>
                <input
                  className="hub-clientes__input"
                  value={avulsoForm.c_trib_nac}
                  onChange={onAvulsoChange('c_trib_nac')}
                  required
                />
              </div>
              <div className="hub-clientes__field">
                <label className="hub-clientes__label">Valor do serviço (R$)</label>
                <input
                  className="hub-clientes__input"
                  value={avulsoForm.v_serv}
                  onChange={onAvulsoChange('v_serv')}
                  required
                  inputMode="decimal"
                />
              </div>
              <div className="hub-clientes__field hub-fiscal__issue-field-span2">
                <label className="hub-clientes__label">Descrição do serviço</label>
                <textarea
                  className="hub-clientes__input"
                  value={avulsoForm.x_desc_serv}
                  onChange={onAvulsoChange('x_desc_serv')}
                  required
                  rows={2}
                />
              </div>
              <div className="hub-clientes__field">
                <label className="hub-clientes__label">CPF do tomador</label>
                <HubBrTaxIdInput
                  className="hub-clientes__input"
                  mode="cpf"
                  value={avulsoForm.tomador_cpf}
                  onChange={(v) => setAvulsoForm((f) => ({ ...f, tomador_cpf: v }))}
                  required
                />
              </div>
              <div className="hub-clientes__field">
                <label className="hub-clientes__label">Nome do tomador</label>
                <input
                  className="hub-clientes__input"
                  value={avulsoForm.tomador_nome}
                  onChange={onAvulsoChange('tomador_nome')}
                  required
                />
              </div>
            </div>
          ) : null}

          {mode === 'nfce_sim_avulso' ? (
            <div className="hub-fiscal__issue-fields-grid">
              <div className="hub-clientes__field">
                <label className="hub-clientes__label">CNPJ do emitente</label>
                <HubBrTaxIdInput
                  className="hub-clientes__input"
                  mode="cnpj"
                  value={avulsoForm.cnpj}
                  onChange={(v) => setAvulsoForm((f) => ({ ...f, cnpj: v }))}
                  required
                />
              </div>
              <div className="hub-clientes__field">
                <label className="hub-clientes__label">IE (teste)</label>
                <input
                  className="hub-clientes__input"
                  value={avulsoForm.im}
                  onChange={onAvulsoChange('im')}
                  required
                  placeholder="Inscrição estadual"
                />
              </div>
              <div className="hub-clientes__field">
                <label className="hub-clientes__label">Município (IBGE)</label>
                <input
                  className="hub-clientes__input"
                  value={avulsoForm.c_mun}
                  onChange={onAvulsoChange('c_mun')}
                  required
                  inputMode="numeric"
                />
              </div>
              <div className="hub-clientes__field">
                <label className="hub-clientes__label">Valor do item (R$)</label>
                <input
                  className="hub-clientes__input"
                  value={nfceAvulsoValue}
                  onChange={(e) => setNfceAvulsoValue(e.target.value)}
                  required
                  inputMode="decimal"
                />
              </div>
              <div className="hub-clientes__field hub-fiscal__issue-field-span2">
                <label className="hub-clientes__label">Descrição (opcional)</label>
                <input
                  className="hub-clientes__input"
                  value={avulsoForm.x_desc_serv}
                  onChange={onAvulsoChange('x_desc_serv')}
                />
              </div>
              <p className="hub-fiscal__config-hint hub-fiscal__issue-field-span2" role="note">
                <AlertTriangle size={14} aria-hidden />
                Este modo admite placeholders tributários explícitos só para teste. O fluxo com
                produtos do inventário exige perfil aprovado.
              </p>
            </div>
          ) : null}

          {error ? (
            <p className="hub-fiscal__form-error" role="alert">
              {error}
            </p>
          ) : null}

          {simResult ? (
            <div className="hub-fiscal__homolog-result" role="status">
              <p className="hub-fiscal__list-item-title">Simulação concluída</p>
              <p className="hub-fiscal__list-item-sub">
                Resultado local — não aparece na lista de documentos.
              </p>
              <ul className="hub-fiscal__result-meta">
                <li>
                  <span>Número</span>
                  <code>{simResult.nNfse ?? '—'}</code>
                </li>
                <li>
                  <span>Chave de acesso</span>
                  <code>{simResult.accessKey}</code>
                </li>
              </ul>
            </div>
          ) : null}

          {nfceResult ? (
            <div className="hub-fiscal__homolog-result" role="status">
              <p className="hub-fiscal__list-item-title">Rascunho NFC-e gerado</p>
              <p className="hub-fiscal__list-item-sub">
                Transmissão ao SEFAZ ainda não está disponível. Fatia 5 permanece bloqueada.
              </p>
            </div>
          ) : null}

          {liveOk ? (
            <div className="hub-fiscal__homolog-result" role="status">
              <p className="hub-fiscal__list-item-title">{liveOk}</p>
              <p className="hub-fiscal__list-item-sub">
                Snapshot fiscal imutável registrado. Confira em Documentos fiscais.
              </p>
            </div>
          ) : null}
        </form>
      )}
    </HubSidePanel>
  );
};

export default HubFiscalIssueDrawer;
