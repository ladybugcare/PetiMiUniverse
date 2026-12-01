import React from 'react';
import { Inbox } from 'lucide-react';

type HubSystemSettingsEmptyProps = {
  title?: string;
  description?: string;
};

export const HubSystemSettingsEmpty: React.FC<HubSystemSettingsEmptyProps> = ({
  title = 'Nada para mostrar',
  description = 'Não há configurações disponíveis para o seu perfil.',
}) => (
  <div className="hub-config-catalog__empty" role="status">
    <span className="hub-config-catalog__empty-icon" aria-hidden>
      <Inbox size={28} strokeWidth={1.75} />
    </span>
    <p className="hub-config-catalog__empty-title">{title}</p>
    <p className="hub-config-catalog__empty-desc">{description}</p>
  </div>
);

export default HubSystemSettingsEmpty;
