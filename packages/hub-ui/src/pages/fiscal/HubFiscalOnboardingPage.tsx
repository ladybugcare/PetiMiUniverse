import React from 'react';
import { ClipboardCheck } from 'lucide-react';

const ONBOARDING_STEPS = [
  {
    code: 'RL-O01 / G-04',
    title: 'Estabelecimento fiscal, unidade e segregação de estoque',
    desc: 'Associação temporal unidade → emitente sem fallback e validação de elegibilidade NFC-e.',
    status: 'Aguardando ADR-F02',
  },
  {
    code: 'RL-O02',
    title: 'Cadastro fiscal completo e conferência IBGE / ADN',
    desc: 'Razão social, CNPJ, IE, IM, regime Simples Nacional, endereço estruturado e cMun.',
    status: 'Aguardando ADR-F02',
  },
  {
    code: 'RL-O03',
    title: 'Certificado A1 e CSC de homologação isolados por ambiente',
    desc: 'Custódia aprovada pelo ADR-F03 com isolamento por titular, finalidade e ambiente.',
    status: 'Bloqueado até ADR-F03',
  },
  {
    code: 'RL-O04',
    title: 'Perfis fiscais versionados aprovados pelo contador',
    desc: 'Regras de serviços, produtos SP, consumo clínico, taxas e pacotes formalmente validadas.',
    status: 'Pendente parecer contábil',
  },
  {
    code: 'RL-O08 / RL-O09',
    title: 'Validação em homologação (tpAmb=2) e autorização explícita de produção',
    desc: 'Nenhum emitente entra em produção automaticamente; requer Gate 0 GO, Gate GP e dupla confirmação.',
    status: 'Produção bloqueada',
  },
] as const;

const HubFiscalOnboardingPage: React.FC = () => {
  return (
    <div className="hub-fiscal__page">
      <div className="hub-fiscal__header">
        <div>
          <h1 className="hub-fiscal__title">Onboarding Fiscal por Emitente</h1>
          <p className="hub-fiscal__subtitle">
            Fluxo obrigatório antes de qualquer emissão em homologação ou produção. Nenhum
            estabelecimento é ativado automaticamente.
          </p>
        </div>
      </div>

      <section className="hub-fiscal__card">
        <h2 className="hub-fiscal__card-title">
          <ClipboardCheck size={18} strokeWidth={1.8} aria-hidden />
          Etapas Obrigatórias (`RL-O01` a `RL-O10`)
        </h2>
        <ul className="hub-fiscal__list">
          {ONBOARDING_STEPS.map((step) => (
            <li key={step.code} className="hub-fiscal__list-item">
              <div>
                <p className="hub-fiscal__list-item-title">
                  {step.code} — {step.title}
                </p>
                <p className="hub-fiscal__list-item-sub">{step.desc}</p>
              </div>
              <span className="hub-fiscal__badge hub-fiscal__badge--pending">{step.status}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
};

export default HubFiscalOnboardingPage;
