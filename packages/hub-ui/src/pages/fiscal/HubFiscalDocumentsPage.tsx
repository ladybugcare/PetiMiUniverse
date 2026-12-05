import React, { useState } from 'react';
import { Loader2, ShieldAlert } from 'lucide-react';
import { getStoredClinicId } from '@petimi/web-core';
import {
  hubFiscalApi,
  type HubFiscalNfseHomologSimResponse,
} from '../../api/hubFiscalApi';
import HubFiscalLiveIssueSection from './HubFiscalLiveIssueSection';
import HubFiscalDocumentsPanel from './HubFiscalDocumentsPanel';

type FormState = {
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

const DEFAULT_FORM: FormState = {
  cnpj: '11.222.333/0001-81',
  im: '12345678',
  x_nome: 'PETMI CLINICA E PET SHOP LTDA',
  c_mun: '3550308',
  x_mun: 'Sao Paulo',
  c_trib_nac: '050801',
  x_desc_serv: 'Banho e tosa higienica — homologação Hub (placeholder técnico)',
  v_serv: '120.00',
  tomador_cpf: '111.444.777-35',
  tomador_nome: 'Tomador Teste Homologacao',
};

const HubFiscalDocumentsPage: React.FC = () => {
  const clinicId = getStoredClinicId();
  const [form, setForm] = useState<FormState>(DEFAULT_FORM);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<HubFiscalNfseHomologSimResponse | null>(null);
  const [nfceBusy, setNfceBusy] = useState(false);
  const [nfceError, setNfceError] = useState<string | null>(null);
  const [nfceResult, setNfceResult] = useState<Record<string, unknown> | null>(null);
  const [modelFilter, setModelFilter] = useState<'all' | 'nfse' | 'nfce'>('all');
  const [refreshKey, setRefreshKey] = useState(0);

  const onChange =
    (key: keyof FormState) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      setForm((prev) => ({ ...prev, [key]: e.target.value }));
    };

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!clinicId) {
      setError('Clínica não selecionada.');
      return;
    }
    setSubmitting(true);
    setError(null);
    setResult(null);
    try {
      const issued = await hubFiscalApi.issueNfseHomologSim(clinicId, {
        cnpj: form.cnpj,
        im: form.im || undefined,
        x_nome: form.x_nome,
        c_mun: form.c_mun,
        x_mun: form.x_mun || undefined,
        c_trib_nac: form.c_trib_nac,
        x_desc_serv: form.x_desc_serv,
        v_serv: form.v_serv,
        tomador_cpf: form.tomador_cpf,
        tomador_nome: form.tomador_nome,
      });
      setResult(issued);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Falha ao emitir NFS-e de homologação (sim).';
      setError(message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="hub-fiscal__page">
      <div className="hub-fiscal__header">
        <div>
          <h1 className="hub-fiscal__title">Documentos Fiscais</h1>
          <p className="hub-fiscal__subtitle">
            Painel de NFS-e Nacional e NFC-e 65 (SP). A UI emite apenas em homologação: simulador
            local (certs sintéticos, efêmero) ou emissão live tpAmb=2 com certificado A1 efêmero no
            servidor. Sem produção.
          </p>
        </div>
      </div>

      <section className="hub-fiscal__card">
        <h2 className="hub-fiscal__card-title">
          <ShieldAlert size={18} strokeWidth={1.8} aria-hidden />
          Emitir NFS-e de homologação (modo sim)
        </h2>
        <p className="hub-fiscal__list-item-sub" style={{ marginBottom: 16 }}>
          Resultado efêmero (não persiste em banco). Placeholders tributários — não equivale a
          parecer contábil. Gate 0 permanece fechado; tpAmb=1 bloqueado.
        </p>

        <form className="hub-fiscal__homolog-form" onSubmit={onSubmit}>
          <div className="hub-fiscal__homolog-grid">
            <label>
              CNPJ prestador
              <input value={form.cnpj} onChange={onChange('cnpj')} required autoComplete="off" />
            </label>
            <label>
              Inscrição municipal
              <input value={form.im} onChange={onChange('im')} autoComplete="off" />
            </label>
            <label className="hub-fiscal__homolog-span2">
              Razão social
              <input value={form.x_nome} onChange={onChange('x_nome')} required autoComplete="off" />
            </label>
            <label>
              cMun (IBGE)
              <input value={form.c_mun} onChange={onChange('c_mun')} required autoComplete="off" />
            </label>
            <label>
              Município
              <input value={form.x_mun} onChange={onChange('x_mun')} autoComplete="off" />
            </label>
            <label>
              cTribNac
              <input
                value={form.c_trib_nac}
                onChange={onChange('c_trib_nac')}
                required
                autoComplete="off"
              />
            </label>
            <label>
              Valor do serviço (vServ)
              <input value={form.v_serv} onChange={onChange('v_serv')} required autoComplete="off" />
            </label>
            <label className="hub-fiscal__homolog-span2">
              Descrição do serviço
              <textarea
                value={form.x_desc_serv}
                onChange={onChange('x_desc_serv')}
                required
                rows={2}
              />
            </label>
            <label>
              CPF tomador
              <input
                value={form.tomador_cpf}
                onChange={onChange('tomador_cpf')}
                required
                autoComplete="off"
              />
            </label>
            <label>
              Nome tomador
              <input
                value={form.tomador_nome}
                onChange={onChange('tomador_nome')}
                required
                autoComplete="off"
              />
            </label>
          </div>

          {error ? (
            <p className="hub-fiscal__form-error" role="alert">
              {error}
            </p>
          ) : null}

          <div className="hub-fiscal__homolog-actions">
            <button type="submit" className="hub-fiscal__btn-primary" disabled={submitting || !clinicId}>
              {submitting ? (
                <>
                  <Loader2 size={16} className="hub-fiscal__spin" aria-hidden />
                  Emitindo…
                </>
              ) : (
                'Emitir NFS-e (sim / homologação)'
              )}
            </button>
          </div>
        </form>

        {result ? (
          <div className="hub-fiscal__homolog-result" role="status">
            <p className="hub-fiscal__list-item-title">NFS-e autorizada no simulador</p>
            <ul className="hub-fiscal__result-meta">
              <li>
                <span>Chave</span>
                <code>{result.accessKey}</code>
              </li>
              <li>
                <span>Id DPS (45)</span>
                <code>{result.idDps45}</code>
              </li>
              <li>
                <span>Consulta (42)</span>
                <code>{result.idConsulta42}</code>
              </li>
              <li>
                <span>nNFSe</span>
                <code>{result.nNfse ?? '—'}</code>
              </li>
              <li>
                <span>Persistência</span>
                <code>{result.persistence}</code>
              </li>
            </ul>
          </div>
        ) : null}
      </section>

      <section className="hub-fiscal__card" style={{ marginTop: 20 }}>
        <h2 className="hub-fiscal__card-title">Emitir NFC-e 65 (sim / rascunho homologação)</h2>
        <p className="hub-fiscal__list-item-sub" style={{ marginBottom: 16 }}>
          Sem A1/CSC reais. Monta rascunho tpAmb=2 + contingência tpEmis=9. PoC 2 live permanece
          BLOCKED (Gate 0). Placeholders tributários explícitos.
        </p>
        {nfceError ? (
          <p className="hub-fiscal__form-error" role="alert">
            {nfceError}
          </p>
        ) : null}
        <button
          type="button"
          className="hub-fiscal__btn-primary"
          disabled={nfceBusy || !clinicId}
          onClick={() => {
            if (!clinicId) return;
            setNfceBusy(true);
            setNfceError(null);
            setNfceResult(null);
            void hubFiscalApi
              .issueNfceHomologSim(clinicId, {
                cnpj: form.cnpj,
                ie: '123456789012',
                c_mun: form.c_mun,
                v_item_cents: 8990,
                include_contingency: true,
              })
              .then((r) => setNfceResult(r))
              .catch((err: unknown) => {
                setNfceError(err instanceof Error ? err.message : 'Falha NFC-e sim.');
              })
              .finally(() => setNfceBusy(false));
          }}
        >
          {nfceBusy ? (
            <>
              <Loader2 size={16} className="hub-fiscal__spin" aria-hidden /> Gerando rascunho…
            </>
          ) : (
            'Gerar rascunho NFC-e (sim)'
          )}
        </button>
        {nfceResult ? (
          <div className="hub-fiscal__homolog-result" role="status" style={{ marginTop: 12 }}>
            <p className="hub-fiscal__list-item-title">Rascunho NFC-e (sim)</p>
            <ul className="hub-fiscal__result-meta">
              <li>
                <span>tpAmb</span>
                <code>{String(nfceResult.tpAmb)}</code>
              </li>
              <li>
                <span>tpEmis</span>
                <code>{String((nfceResult.draft as { tpEmis?: number } | undefined)?.tpEmis)}</code>
              </li>
              <li>
                <span>Contingência</span>
                <code>
                  {nfceResult.contingencyDraft
                    ? `tpEmis=${String((nfceResult.contingencyDraft as { tpEmis?: number }).tpEmis)}`
                    : '—'}
                </code>
              </li>
              <li>
                <span>PoC 2 live</span>
                <code>{String(nfceResult.poc2LiveStatus)}</code>
              </li>
            </ul>
          </div>
        ) : null}
      </section>

      <HubFiscalLiveIssueSection onIssued={() => setRefreshKey((k) => k + 1)} />

      <div style={{ marginTop: 16, display: 'flex', gap: 8 }}>
        {(['all', 'nfse', 'nfce'] as const).map((f) => (
          <button
            key={f}
            type="button"
            className="hub-fiscal__btn-primary"
            aria-pressed={modelFilter === f}
            onClick={() => setModelFilter(f)}
          >
            Filtro {f === 'all' ? 'todos' : f.toUpperCase()}
          </button>
        ))}
      </div>

      <HubFiscalDocumentsPanel refreshKey={refreshKey} modelFilter={modelFilter} />
    </div>
  );
};

export default HubFiscalDocumentsPage;
