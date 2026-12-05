import React, { useEffect, useState } from 'react';
import { Loader2, ShieldAlert } from 'lucide-react';
import { getStoredClinicId } from '@petimi/web-core';
import {
  hubFiscalApi,
  isHubFiscalApiUnavailable,
  type HubFiscalEmitter,
} from '../../api/hubFiscalApi';

type Props = { onIssued?: () => void };

/**
 * Emissão live em homologação. O A1 fica só no servidor (env) — sem upload e sem senha no browser.
 */
const HubFiscalLiveIssueSection: React.FC<Props> = ({ onIssued }) => {
  const clinicId = getStoredClinicId();
  const [emitters, setEmitters] = useState<HubFiscalEmitter[]>([]);
  const [emitterId, setEmitterId] = useState('');
  const [unitId, setUnitId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [form, setForm] = useState({
    // Defaults alinhados à PoC 1 Ladybug Labs (Produção Restrita).
    c_trib_nac: '080201',
    x_desc_serv: 'Servico homologacao Ladybug Labs — PetMi Hub',
    v_serv: '10.00',
    tomador_cpf: '11144477735',
    tomador_nome: 'Tomador Homologacao',
  });

  useEffect(() => {
    if (!clinicId) return;
    hubFiscalApi
      .listEmitters(clinicId)
      .then((r) => {
        const ready = (r.emitters ?? []).filter((e) => e.homologation_ready);
        setEmitters(ready);
      })
      .catch((e) => {
        if (!isHubFiscalApiUnavailable(e)) {
          setError(e instanceof Error ? e.message : 'Falha ao carregar emitentes.');
        }
      });
  }, [clinicId]);

  const selected = emitters.find((e) => e.id === emitterId);
  const readyUnitId = selected?.unit_links?.find((l) => l.unit_id)?.unit_id;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const effectiveUnitId = unitId.trim() || readyUnitId || '';
    if (!clinicId || !selected || !effectiveUnitId) {
      setError('Selecione emitente homologation_ready e informe unit_id.');
      return;
    }
    setBusy(true);
    setError(null);
    setOk(null);
    try {
      const res = await hubFiscalApi.issueNfseHomolog(clinicId, {
        emitter_id: selected.id,
        unit_id: effectiveUnitId,
        fiscal_emitter_id: selected.id,
        cnpj: selected.cnpj,
        im: selected.im ?? undefined,
        x_nome: selected.legal_name,
        c_mun: selected.c_mun,
        c_trib_nac: form.c_trib_nac,
        x_desc_serv: form.x_desc_serv,
        v_serv: form.v_serv,
        tomador_cpf: form.tomador_cpf,
        tomador_nome: form.tomador_nome,
      } as never);
      setOk(
        `Autorizada (live efêmero). Documento: ${
          (res as { documentId?: string; document?: { id?: string } }).documentId ??
          (res as { document?: { id?: string } }).document?.id ??
          '—'
        }`,
      );
      onIssued?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha na emissão live.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="hub-fiscal__card" style={{ marginTop: 20 }}>
      <h2 className="hub-fiscal__card-title">
        <ShieldAlert size={18} strokeWidth={1.8} aria-hidden />
        Emitir NFS-e live (Produção Restrita / A1 efêmero)
      </h2>
      <p className="hub-fiscal__list-item-sub" style={{ marginBottom: 12 }}>
        Certificado A1 carregado só no servidor via{' '}
        <code>HUB_FISCAL_HOMOLOG_PFX_PATH</code> (fora do Git) + senha em arquivo/env. Sem upload na
        UI, sem vault, sem persistir o PFX. Gate 0 fechado.
      </p>
      <form className="hub-fiscal__homolog-form" onSubmit={submit}>
        <div className="hub-fiscal__homolog-grid">
          <label>
            Emitente
            <select
              value={emitterId}
              onChange={(e) => setEmitterId(e.target.value)}
              required
            >
              <option value="">
                {emitters.length === 0 ? 'Nenhum emitente homologation_ready' : 'Selecione…'}
              </option>
              {emitters.map((em) => (
                <option key={em.id} value={em.id}>
                  {em.legal_name} ({em.cnpj})
                </option>
              ))}
            </select>
          </label>
          <label>
            unit_id
            <input
              value={unitId || readyUnitId || ''}
              onChange={(e) => setUnitId(e.target.value)}
              required
              placeholder="UUID da unidade"
              autoComplete="off"
            />
          </label>
          <label>
            cTribNac
            <input
              value={form.c_trib_nac}
              onChange={(e) => setForm((f) => ({ ...f, c_trib_nac: e.target.value }))}
              required
            />
          </label>
          <label>
            vServ
            <input
              value={form.v_serv}
              onChange={(e) => setForm((f) => ({ ...f, v_serv: e.target.value }))}
              required
            />
          </label>
          <label className="hub-fiscal__homolog-span2">
            Descrição
            <textarea
              value={form.x_desc_serv}
              onChange={(e) => setForm((f) => ({ ...f, x_desc_serv: e.target.value }))}
              required
              rows={2}
            />
          </label>
          <label>
            CPF tomador
            <input
              value={form.tomador_cpf}
              onChange={(e) => setForm((f) => ({ ...f, tomador_cpf: e.target.value }))}
              required
            />
          </label>
          <label>
            Nome tomador
            <input
              value={form.tomador_nome}
              onChange={(e) => setForm((f) => ({ ...f, tomador_nome: e.target.value }))}
              required
            />
          </label>
        </div>
        {error ? (
          <p className="hub-fiscal__form-error" role="alert">
            {error}
          </p>
        ) : null}
        {ok ? (
          <p className="hub-fiscal__homolog-result" role="status">
            {ok}
          </p>
        ) : null}
        <div className="hub-fiscal__homolog-actions">
          <button type="submit" className="hub-fiscal__btn-primary" disabled={busy || !clinicId}>
            {busy ? (
              <>
                <Loader2 size={16} className="hub-fiscal__spin" aria-hidden />
                Transmitindo…
              </>
            ) : (
              'Emitir NFS-e live (homologação)'
            )}
          </button>
        </div>
      </form>
    </section>
  );
};

export default HubFiscalLiveIssueSection;
