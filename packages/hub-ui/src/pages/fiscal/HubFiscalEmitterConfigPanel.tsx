import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Loader2 } from 'lucide-react';
import {
  hubFiscalApi,
  type HubFiscalEmitter,
  type HubFiscalEmitterConfig,
  type HubFiscalTotTribMode,
} from '../../api/hubFiscalApi';
import { HubSidePanel } from '../../components/HubSidePanel';
import { useAlert } from '../../components/AlertProvider';
import { fiscalTaxRegimeLabel, formatFiscalDate } from './fiscalUiLabels';

type Props = {
  open: boolean;
  clinicId: string;
  emitter: HubFiscalEmitter | null;
  onClose: () => void;
  onChanged?: () => void;
};

const OP_SIMP_NAC_BY_REGIME: Record<string, number | undefined> = {
  normal: 1,
  simples_mei: 2,
  simples_me_epp: 3,
};

const OP_SIMP_NAC_LABEL: Record<number, string> = {
  1: 'Não optante pelo Simples Nacional',
  2: 'MEI',
  3: 'Simples Nacional — ME/EPP',
};

const REG_AP_TRIB_SN_OPTIONS = [
  { value: 1, label: 'Tributos federais e municipal pelo Simples Nacional' },
  { value: 2, label: 'Federais pelo Simples Nacional; ISS fora do Simples' },
  { value: 3, label: 'Federais e municipal fora do Simples Nacional' },
];

const REG_ESP_TRIB_OPTIONS = [
  { value: 0, label: 'Nenhum' },
  { value: 1, label: 'Ato cooperado' },
  { value: 2, label: 'Estimativa' },
  { value: 3, label: 'Microempresa municipal' },
  { value: 4, label: 'Notário ou registrador' },
  { value: 5, label: 'Profissional autônomo' },
  { value: 6, label: 'Sociedade de profissionais' },
  { value: 9, label: 'Outros' },
];

const TOT_TRIB_OPTIONS: Record<number, Array<{ value: HubFiscalTotTribMode; label: string }>> = {
  1: [{ value: 'p_tot_trib', label: 'Percentuais federal, estadual e municipal' }],
  2: [
    { value: 'ind_tot_trib_zero', label: 'Não informar tributos aproximados' },
    { value: 'p_tot_trib', label: 'Percentuais federal, estadual e municipal' },
  ],
  3: [{ value: 'p_tot_trib_sn', label: 'Percentual do Simples Nacional' }],
};

const STATUS_LABEL: Record<string, string> = {
  draft: 'Rascunho',
  approved: 'Em vigor',
  superseded: 'Substituída',
};

type Draft = {
  nfse_serie: string;
  nfse_next_number: string;
  nfce_serie: string;
  nfce_next_number: string;
  reg_ap_trib_sn: string;
  reg_esp_trib: string;
  tot_trib_mode: HubFiscalTotTribMode | '';
  p_sn: string;
  p_fed: string;
  p_est: string;
  p_mun: string;
};

function draftFrom(config: HubFiscalEmitterConfig | null, opSimpNac: number | undefined): Draft {
  const modes = opSimpNac ? TOT_TRIB_OPTIONS[opSimpNac] : undefined;
  const sameRegime = config && config.nfse_op_simp_nac === opSimpNac;
  const pct = (v: number | string | null | undefined) => (v == null ? '' : String(v).replace('.', ','));
  return {
    nfse_serie: config?.nfse_serie ?? '1',
    nfse_next_number: config?.nfse_next_number != null ? String(config.nfse_next_number) : '',
    nfce_serie: config?.nfce_serie ?? '',
    nfce_next_number: config?.nfce_next_number != null ? String(config.nfce_next_number) : '',
    reg_ap_trib_sn: sameRegime && config?.nfse_reg_ap_trib_sn != null ? String(config.nfse_reg_ap_trib_sn) : '',
    reg_esp_trib: config?.nfse_reg_esp_trib != null ? String(config.nfse_reg_esp_trib) : '0',
    tot_trib_mode:
      sameRegime && config?.nfse_tot_trib_mode ? config.nfse_tot_trib_mode : modes?.length === 1 ? modes[0].value : '',
    p_sn: sameRegime ? pct(config?.nfse_p_tot_trib_sn) : '',
    p_fed: sameRegime ? pct(config?.nfse_p_tot_trib_fed) : '',
    p_est: sameRegime ? pct(config?.nfse_p_tot_trib_est) : '',
    p_mun: sameRegime ? pct(config?.nfse_p_tot_trib_mun) : '',
  };
}

function parsePercent(raw: string): number | null {
  const t = raw.trim().replace(',', '.');
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : NaN;
}

function describeConfig(c: HubFiscalEmitterConfig): string {
  const parts = [`Série NFS-e ${c.nfse_serie ?? '—'}`];
  if (c.nfse_op_simp_nac) parts.push(OP_SIMP_NAC_LABEL[c.nfse_op_simp_nac] ?? `opção ${c.nfse_op_simp_nac}`);
  if (c.nfse_tot_trib_mode === 'p_tot_trib_sn') parts.push(`tributos aproximados ${c.nfse_p_tot_trib_sn ?? '—'}%`);
  if (c.nfse_tot_trib_mode === 'p_tot_trib') {
    parts.push(
      `tributos aproximados ${c.nfse_p_tot_trib_fed ?? '—'}% / ${c.nfse_p_tot_trib_est ?? '—'}% / ${c.nfse_p_tot_trib_mun ?? '—'}%`,
    );
  }
  if (c.nfse_tot_trib_mode === 'ind_tot_trib_zero') parts.push('sem tributos aproximados');
  if (c.nfce_serie) parts.push(`série NFC-e ${c.nfce_serie}`);
  return parts.join(' · ');
}

export const HubFiscalEmitterConfigPanel: React.FC<Props> = ({ open, clinicId, emitter, onClose, onChanged }) => {
  const { showSuccess } = useAlert();
  const [configs, setConfigs] = useState<HubFiscalEmitterConfig[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>(() => draftFrom(null, undefined));
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [approveError, setApproveError] = useState<string | null>(null);

  const regime = emitter?.tax_regime ?? 'unknown';
  const opSimpNac = OP_SIMP_NAC_BY_REGIME[regime];
  const current = useMemo(() => configs.find((c) => c.approval_status === 'approved') ?? null, [configs]);

  const load = useCallback(async () => {
    if (!emitter) return;
    setLoading(true);
    setLoadError(null);
    try {
      const res = await hubFiscalApi.listEmitterConfigs(clinicId, emitter.id);
      const list = [...res.configs].sort((a, b) => b.version_no - a.version_no);
      setConfigs(list);
      setDraft(draftFrom(list.find((c) => c.approval_status === 'approved') ?? list[0] ?? null, opSimpNac));
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Não foi possível carregar as configurações.');
    } finally {
      setLoading(false);
    }
  }, [clinicId, emitter, opSimpNac]);

  useEffect(() => {
    if (open) {
      setFormError(null);
      setApproveError(null);
      void load();
    }
  }, [open, load]);

  const set = (key: keyof Draft) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setDraft((d) => ({ ...d, [key]: e.target.value }));

  const onCreateDraft = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!emitter || !opSimpNac) return;
    setFormError(null);
    if (!/^\d{1,5}$/.test(draft.nfse_serie.trim())) {
      setFormError('A série da NFS-e deve ter de 1 a 5 dígitos.');
      return;
    }
    if (draft.nfce_serie.trim() && !/^\d{1,3}$/.test(draft.nfce_serie.trim())) {
      setFormError('A série da NFC-e deve ter de 1 a 3 dígitos.');
      return;
    }
    if (!draft.tot_trib_mode) {
      setFormError('Escolha como informar os tributos aproximados.');
      return;
    }
    if (opSimpNac === 3 && !draft.reg_ap_trib_sn) {
      setFormError('Informe o regime de apuração do Simples Nacional.');
      return;
    }
    const pSn = parsePercent(draft.p_sn);
    const pFed = parsePercent(draft.p_fed);
    const pEst = parsePercent(draft.p_est);
    const pMun = parsePercent(draft.p_mun);
    if ([pSn, pFed, pEst, pMun].some((v) => Number.isNaN(v))) {
      setFormError('Percentuais devem estar entre 0 e 100.');
      return;
    }
    if (draft.tot_trib_mode === 'p_tot_trib_sn' && pSn == null) {
      setFormError('Informe o percentual de tributos do Simples Nacional, conforme orientação contábil.');
      return;
    }
    if (draft.tot_trib_mode === 'p_tot_trib' && (pFed == null || pEst == null || pMun == null)) {
      setFormError('Informe os percentuais federal, estadual e municipal, conforme orientação contábil.');
      return;
    }
    const intOrNull = (v: string) => (v.trim() ? Number(v.trim()) : null);
    setSaving(true);
    try {
      await hubFiscalApi.createEmitterConfigDraft(clinicId, {
        fiscal_emitter_id: emitter.id,
        nfse_serie: draft.nfse_serie.trim(),
        nfse_next_number: intOrNull(draft.nfse_next_number),
        nfce_serie: draft.nfce_serie.trim() || null,
        nfce_next_number: intOrNull(draft.nfce_next_number),
        nfse_op_simp_nac: opSimpNac,
        nfse_reg_ap_trib_sn: opSimpNac === 3 ? Number(draft.reg_ap_trib_sn) : null,
        nfse_reg_esp_trib: Number(draft.reg_esp_trib),
        nfse_tot_trib_mode: draft.tot_trib_mode,
        nfse_p_tot_trib_sn: draft.tot_trib_mode === 'p_tot_trib_sn' ? pSn : null,
        nfse_p_tot_trib_fed: draft.tot_trib_mode === 'p_tot_trib' ? pFed : null,
        nfse_p_tot_trib_est: draft.tot_trib_mode === 'p_tot_trib' ? pEst : null,
        nfse_p_tot_trib_mun: draft.tot_trib_mode === 'p_tot_trib' ? pMun : null,
      });
      showSuccess('Rascunho criado. Revise e aprove para usar nas emissões.');
      await load();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Não foi possível salvar o rascunho.');
    } finally {
      setSaving(false);
    }
  };

  const onApprove = async (config: HubFiscalEmitterConfig) => {
    setApprovingId(config.id);
    setApproveError(null);
    try {
      await hubFiscalApi.approveEmitterConfig(clinicId, config.id);
      showSuccess(`Versão ${config.version_no} aprovada e em vigor.`);
      await load();
      onChanged?.();
    } catch (err) {
      setApproveError(err instanceof Error ? err.message : 'Não foi possível aprovar a configuração.');
    } finally {
      setApprovingId(null);
    }
  };

  const modes = opSimpNac ? TOT_TRIB_OPTIONS[opSimpNac] : [];

  return (
    <HubSidePanel
      open={open}
      onClose={onClose}
      title="Configuração tributária do emitente"
      subtitle={emitter ? `${emitter.legal_name} · ${fiscalTaxRegimeLabel(regime)}` : undefined}
      size="wide"
      footer={
        <div className="hub-fiscal__modal-footer">
          <button type="button" className="hub-fiscal__btn-secondary" onClick={onClose} disabled={saving}>
            Fechar
          </button>
          <button
            type="submit"
            form="hub-fiscal-emitter-config-form"
            className="hub-fiscal__btn-primary"
            disabled={saving || !opSimpNac || loading}
          >
            {saving ? <Loader2 size={16} className="hub-fiscal__spin" aria-hidden /> : null}
            Salvar rascunho
          </button>
        </div>
      }
    >
      {!opSimpNac ? (
        <div className="hub-fiscal__error-box" role="alert">
          O regime tributário do emitente não foi informado. Informe o regime em “Completar cadastro” antes de
          configurar os tributos — o sistema não presume regime.
        </div>
      ) : current && current.nfse_op_simp_nac !== opSimpNac ? (
        <div className="hub-fiscal__error-box" role="alert">
          A configuração em vigor foi aprovada para outro regime. As emissões ficam bloqueadas até uma nova versão
          compatível com “{fiscalTaxRegimeLabel(regime)}” ser aprovada.
        </div>
      ) : null}

      <h3 className="hub-fiscal__card-title" style={{ marginTop: 8 }}>
        Versões
      </h3>
      {loading ? (
        <p className="hub-fiscal__card-desc">
          <Loader2 size={14} className="hub-fiscal__spin" aria-hidden /> Carregando…
        </p>
      ) : loadError ? (
        <div className="hub-fiscal__error-box" role="alert">
          {loadError}
        </div>
      ) : configs.length === 0 ? (
        <p className="hub-fiscal__list-item-sub">Nenhuma versão cadastrada. Crie o primeiro rascunho abaixo.</p>
      ) : (
        <ul className="hub-fiscal__list">
          {configs.map((c) => (
            <li key={c.id} className="hub-fiscal__list-item">
              <div>
                <p className="hub-fiscal__list-item-title">Versão {c.version_no}</p>
                <p className="hub-fiscal__list-item-sub">{describeConfig(c)}</p>
                <p className="hub-fiscal__list-item-sub">
                  {c.approval_status === 'draft'
                    ? `Criada em ${formatFiscalDate(c.created_at)}`
                    : `Vigência: ${formatFiscalDate(c.effective_from)}${
                        c.effective_until ? ` até ${formatFiscalDate(c.effective_until)}` : ' em diante'
                      }`}
                </p>
              </div>
              <div className="hub-fiscal__row-actions">
                <span
                  className={`hub-fiscal__badge hub-fiscal__badge--${
                    c.approval_status === 'approved' ? 'ok' : c.approval_status === 'draft' ? 'pending' : 'neutral'
                  }`}
                >
                  {STATUS_LABEL[c.approval_status] ?? c.approval_status}
                </span>
                {c.approval_status === 'draft' ? (
                  <button
                    type="button"
                    className="hub-fiscal__btn-secondary"
                    disabled={approvingId !== null || !opSimpNac}
                    onClick={() => void onApprove(c)}
                  >
                    {approvingId === c.id ? <Loader2 size={14} className="hub-fiscal__spin" aria-hidden /> : null}
                    Aprovar
                  </button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
      {approveError ? (
        <p className="hub-fiscal__form-error" role="alert">
          {approveError}
        </p>
      ) : null}

      <h3 className="hub-fiscal__card-title" style={{ marginTop: 16 }}>
        Nova versão
      </h3>
      <p className="hub-fiscal__list-item-sub">
        Versões aprovadas não são editadas: cada mudança gera uma nova versão, e a anterior é encerrada na
        aprovação. Os percentuais devem vir da orientação contábil da clínica.
      </p>
      <form id="hub-fiscal-emitter-config-form" className="hub-fiscal__homolog-form" onSubmit={onCreateDraft}>
        <div className="hub-fiscal__homolog-grid">
          <label className="hub-fiscal__homolog-span2">
            Situação no Simples Nacional (definida pelo regime do emitente)
            <input value={opSimpNac ? OP_SIMP_NAC_LABEL[opSimpNac] : 'Regime não informado'} disabled readOnly />
          </label>
          {opSimpNac === 3 ? (
            <label className="hub-fiscal__homolog-span2" htmlFor="hub-fiscal-cfg-regap">
              Regime de apuração do Simples Nacional
              <select id="hub-fiscal-cfg-regap" value={draft.reg_ap_trib_sn} onChange={set('reg_ap_trib_sn')} required>
                <option value="">Selecione…</option>
                {REG_AP_TRIB_SN_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <label className="hub-fiscal__homolog-span2" htmlFor="hub-fiscal-cfg-regesp">
            Regime especial de tributação municipal
            <select id="hub-fiscal-cfg-regesp" value={draft.reg_esp_trib} onChange={set('reg_esp_trib')}>
              {REG_ESP_TRIB_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <label className="hub-fiscal__homolog-span2" htmlFor="hub-fiscal-cfg-tottrib">
            Tributos aproximados na nota
            <select
              id="hub-fiscal-cfg-tottrib"
              value={draft.tot_trib_mode}
              onChange={set('tot_trib_mode')}
              disabled={!opSimpNac}
              required
            >
              <option value="">Selecione…</option>
              {modes.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          {draft.tot_trib_mode === 'p_tot_trib_sn' ? (
            <label>
              Percentual do Simples Nacional (%)
              <input value={draft.p_sn} onChange={set('p_sn')} inputMode="decimal" placeholder="Ex.: 6,00" required />
            </label>
          ) : null}
          {draft.tot_trib_mode === 'p_tot_trib' ? (
            <>
              <label>
                Federal (%)
                <input value={draft.p_fed} onChange={set('p_fed')} inputMode="decimal" required />
              </label>
              <label>
                Estadual (%)
                <input value={draft.p_est} onChange={set('p_est')} inputMode="decimal" required />
              </label>
              <label>
                Municipal (%)
                <input value={draft.p_mun} onChange={set('p_mun')} inputMode="decimal" required />
              </label>
            </>
          ) : null}
          <label>
            Série da NFS-e
            <input value={draft.nfse_serie} onChange={set('nfse_serie')} inputMode="numeric" maxLength={5} required />
          </label>
          <label>
            Próximo número da NFS-e (opcional)
            <input value={draft.nfse_next_number} onChange={set('nfse_next_number')} inputMode="numeric" />
          </label>
          <label>
            Série da NFC-e (opcional)
            <input value={draft.nfce_serie} onChange={set('nfce_serie')} inputMode="numeric" maxLength={3} />
          </label>
          <label>
            Próximo número da NFC-e (opcional)
            <input value={draft.nfce_next_number} onChange={set('nfce_next_number')} inputMode="numeric" />
          </label>
        </div>
        {formError ? (
          <p className="hub-fiscal__form-error" role="alert">
            {formError}
          </p>
        ) : null}
      </form>
    </HubSidePanel>
  );
};
