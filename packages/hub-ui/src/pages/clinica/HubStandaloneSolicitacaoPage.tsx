import React, { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, FlaskConical, Share2 } from 'lucide-react';
import { getStoredClinicId, usePermissions } from '@petimi/web-core';
import { HubLoading } from '../../components/HubLoading';
import { hubEncountersApi, type HubEncounter } from '../../api/hubClinicalApi';
import { HubWorkspaceExamOrders } from './HubWorkspaceExamOrders';
import { HubWorkspaceSpecialistReferrals } from './HubWorkspaceSpecialistReferrals';
import type { ClinicRecordsSolicitacaoKind } from './clinic-records/clinicRecordsUtils';
import '../clientes/clientes.css';
import './clinica-page.css';

type Props = {
  kind: ClinicRecordsSolicitacaoKind;
};

/**
 * Página dedicada de pedido de exame ou encaminhamento.
 * Exige `petId` + `encounterId` (atendimento já resolvido no picker do prontuário).
 * Reusa os mesmos formulários/emissão do workspace.
 */
const HubStandaloneSolicitacaoPage: React.FC<Props> = ({ kind }) => {
  const clinicId = getStoredClinicId();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const petId = searchParams.get('petId')?.trim() || '';
  const encounterId = searchParams.get('encounterId')?.trim() || '';
  const { hasPermission, loading: permLoading } = usePermissions();
  const canWrite = hasPermission('hub.clinic.write');
  const canRead = hasPermission('hub.clinic.read');

  const [encounter, setEncounter] = useState<HubEncounter | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (!clinicId || !encounterId) {
      setEncounter(null);
      setLoading(false);
      setLoadError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    void hubEncountersApi
      .get(encounterId, clinicId)
      .then((r) => {
        if (cancelled) return;
        const enc = r.encounter;
        if (petId && enc.pet_id && enc.pet_id !== petId) {
          setEncounter(null);
          setLoadError('Este atendimento não pertence ao pet informado.');
          return;
        }
        if (enc.status === 'completed' || enc.status === 'cancelled') {
          setEncounter(null);
          setLoadError('Este atendimento já foi encerrado. Abra ou crie outro a partir do prontuário.');
          return;
        }
        setEncounter(enc);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setEncounter(null);
        setLoadError((e as Error)?.message || 'Atendimento não encontrado.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [clinicId, encounterId, petId]);

  const backPetId = petId || encounter?.pet_id || '';
  const backTo = backPetId
    ? `/hub/clinica/prontuarios?petId=${encodeURIComponent(backPetId)}&tab=exames`
    : '/hub/clinica/prontuarios';
  const petName = encounter?.pet?.name || 'pet';
  const title =
    kind === 'exam' ? `Pedido de exames — ${petName}` : `Encaminhamento — ${petName}`;
  const subtitle =
    kind === 'exam'
      ? 'Solicite e emita o PDF com link validável neste atendimento.'
      : 'Registre o encaminhamento e emita o PDF com link validável neste atendimento.';
  const TitleIcon = kind === 'exam' ? FlaskConical : Share2;

  if (permLoading || loading) {
    return (
      <div className="hub-standalone-rx">
        <HubLoading label="Carregando…" />
      </div>
    );
  }

  if (!canRead) {
    return (
      <p className="hub-clientes__muted hub-standalone-rx">
        Sem permissão para solicitações clínicas.
      </p>
    );
  }

  if (!clinicId) {
    return <Navigate to="/hub/clinica/prontuarios" replace />;
  }

  if (!encounterId || !petId || loadError || !encounter) {
    return (
      <div className="hub-standalone-rx">
        <p className="hub-clientes__muted">
          {loadError || 'Abra o pedido a partir do prontuário para vincular a um atendimento.'}
        </p>
        <Link to={backTo} className="hub-clientes__link">
          Voltar ao prontuário
        </Link>
      </div>
    );
  }

  const readOnly = !canWrite;

  return (
    <div className="hub-standalone-rx">
      <header className="hub-standalone-rx__topbar">
        <div>
          <button type="button" className="hub-standalone-rx__back" onClick={() => navigate(backTo)}>
            <ArrowLeft size={16} aria-hidden />
            Prontuário de {petName}
          </button>
          <h1 className="hub-standalone-rx__topbar-title">
            <TitleIcon size={20} aria-hidden /> {title}
          </h1>
          <p className="hub-standalone-rx__topbar-subtitle">
            {subtitle}
            {encounter.case?.title ? (
              <>
                {' '}
                Caso: <strong>{encounter.case.title}</strong>.
              </>
            ) : null}
          </p>
        </div>
      </header>

      {!canWrite ? (
        <p className="hub-clientes__muted">Sem permissão para criar ou emitir solicitações.</p>
      ) : (
        <div className="hub-standalone-rx__grid">
          <div className="hub-standalone-rx__main">
            <section className="hub-standalone-rx__card">
              {kind === 'exam' ? (
                <HubWorkspaceExamOrders
                  encounter={encounter}
                  clinicId={clinicId}
                  readOnly={readOnly}
                />
              ) : (
                <HubWorkspaceSpecialistReferrals
                  encounter={encounter}
                  clinicId={clinicId}
                  readOnly={readOnly}
                />
              )}
            </section>
          </div>
        </div>
      )}
    </div>
  );
};

export const HubStandaloneExamOrderPage: React.FC = () => (
  <HubStandaloneSolicitacaoPage kind="exam" />
);

export const HubStandaloneReferralPage: React.FC = () => (
  <HubStandaloneSolicitacaoPage kind="referral" />
);

export default HubStandaloneSolicitacaoPage;
