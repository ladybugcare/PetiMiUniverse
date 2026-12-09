import React, { useState } from 'react';
import { ChevronDown, ChevronRight, Wrench } from 'lucide-react';
import type { HubFiscalStatusResponse } from '../../api/hubFiscalApi';

type Props = {
  status?: HubFiscalStatusResponse | null;
  /** Linhas extras específicas da tela (somente equipe interna). */
  extraLines?: Array<{ label: string; value: string }>;
};

/**
 * Área recolhida com jargão técnico / governança.
 * Fora do fluxo do cliente — só para equipe interna em homologação.
 */
const HubFiscalDiagnosticPanel: React.FC<Props> = ({ status, extraLines = [] }) => {
  const [open, setOpen] = useState(false);
  const gates = status?.governance_gates;

  const lines: Array<{ label: string; value: string }> = [
    { label: 'Ambiente', value: status?.environment ?? '—' },
    { label: 'Emissão em produção', value: 'Desabilitada' },
    {
      label: 'Liberação para produção',
      value: status?.gate0_status === 'closed' ? 'Não liberada' : String(status?.gate0_status ?? '—'),
    },
    {
      label: 'Integração com financeiro, caixa e estoque',
      value: gates?.operational_integration_approved ? 'Aprovada' : 'Bloqueada',
    },
    {
      label: 'Custódia real de certificados',
      value: gates?.certificate_vault_approved ? 'Aprovada' : 'Bloqueada',
    },
    {
      label: 'Ajustes financeiros pendentes',
      value: gates?.financial_g03_fix_approved ? 'Aprovada' : 'Isolada / não aprovada',
    },
    {
      label: 'Parecer contábil',
      value: gates?.accountant_opinion_approved ? 'Aprovado' : 'Pendente',
    },
    {
      label: 'Autorização interna',
      value: status?.authorization ?? '—',
    },
    ...extraLines,
  ];

  return (
    <section className="hub-fiscal__diagnostic" aria-label="Diagnóstico interno">
      <button
        type="button"
        className="hub-fiscal__diagnostic-toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="hub-fiscal__diagnostic-toggle-left">
          <Wrench size={16} strokeWidth={1.8} aria-hidden />
          Diagnóstico interno (equipe PetMi)
        </span>
        {open ? <ChevronDown size={16} aria-hidden /> : <ChevronRight size={16} aria-hidden />}
      </button>
      {open ? (
        <div className="hub-fiscal__diagnostic-body">
          <p className="hub-fiscal__diagnostic-note">
            Informações técnicas e de governança. Não exiba estes códigos a clientes ou à clínica.
          </p>
          <ul className="hub-fiscal__result-meta">
            {lines.map((line) => (
              <li key={line.label}>
                <span>{line.label}</span>
                <code>{line.value}</code>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
};

export default HubFiscalDiagnosticPanel;
