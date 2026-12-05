import React from 'react';
import { KeyRound, Layers, Settings2 } from 'lucide-react';

const HubFiscalSettingsPage: React.FC = () => {
  return (
    <div className="hub-fiscal__page">
      <div className="hub-fiscal__header">
        <div>
          <h1 className="hub-fiscal__title">Configurações Fiscais</h1>
          <p className="hub-fiscal__subtitle">
            Gestão de emitentes fiscais, associação temporal unidade → emitente, séries/numeração,
            perfis tributários versionados e credenciais sob custódia.
          </p>
        </div>
      </div>

      <div className="hub-fiscal__grid">
        <section className="hub-fiscal__card">
          <h2 className="hub-fiscal__card-title">
            <Settings2 size={18} strokeWidth={1.8} aria-hidden />
            Emitentes, Unidades e Séries (ADR-F02)
          </h2>
          <p className="hub-fiscal__card-desc">
            Os cadastros fiscais de emitentes, inscrições estadual/municipal, endereço estruturado
            com IBGE e vínculo temporal unidade → emitente serão habilitados após a aprovação das
            migrations estruturais (`190_+`).
          </p>
          <div>
            <span className="hub-fiscal__badge hub-fiscal__badge--pending">
              Aguardando aprovação ADR-F02
            </span>
          </div>
        </section>

        <section className="hub-fiscal__card">
          <h2 className="hub-fiscal__card-title">
            <Layers size={18} strokeWidth={1.8} aria-hidden />
            Perfis Fiscais Versionados (G-02 / G-05)
          </h2>
          <p className="hub-fiscal__card-desc">
            Serviços e produtos existentes serão vinculados a perfis fiscais versionados sem criar
            catálogos paralelos e sem atribuir códigos tributários fictícios.
          </p>
          <div>
            <span className="hub-fiscal__badge hub-fiscal__badge--pending">
              Pendente parecer contábil + ADR-F02
            </span>
          </div>
        </section>

        <section className="hub-fiscal__card">
          <h2 className="hub-fiscal__card-title">
            <KeyRound size={18} strokeWidth={1.8} aria-hidden />
            Certificados A1 e CSC (ADR-F03)
          </h2>
          <p className="hub-fiscal__card-desc">
            O upload e o armazenamento de certificados A1 reais estão bloqueados até aprovação
            formal e revisão de segurança do cofre com envelope encryption (AES-256-GCM + AAD +
            separação de KEK). Download de chave privada é permanentemente proibido.
          </p>
          <div>
            <span className="hub-fiscal__badge hub-fiscal__badge--blocked">
              Upload bloqueado · ADR-F03 pendente
            </span>
          </div>
        </section>
      </div>
    </div>
  );
};

export default HubFiscalSettingsPage;
