import React from 'react';
import { HubTabs } from '../../components/HubTabs';

const links = [
  { to: '/hub/fiscal', label: 'Visão Geral', end: true as const },
  { to: '/hub/fiscal/documentos', label: 'Documentos Fiscais' },
  { to: '/hub/fiscal/eventos', label: 'Eventos' },
  { to: '/hub/fiscal/pendencias', label: 'Pendências' },
  { to: '/hub/fiscal/onboarding', label: 'Onboarding Fiscal' },
  { to: '/hub/fiscal/perfis', label: 'Perfis e vínculos' },
  { to: '/hub/fiscal/configuracoes', label: 'Configurações' },
  { to: '/hub/fiscal/exportacao', label: 'Exportação Contábil' },
];

const HubFiscalSubnav: React.FC = () => {
  return <HubTabs ariaLabel="Seções do módulo fiscal" items={links} />;
};

export default HubFiscalSubnav;
