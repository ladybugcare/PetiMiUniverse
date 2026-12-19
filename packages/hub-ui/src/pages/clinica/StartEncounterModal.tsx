import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Stethoscope,
  Folder,
  FolderPlus,
  AlertTriangle,
  User,
  Clock,
  Loader2,
} from 'lucide-react';
import { HubSidePanel } from '../../components/HubSidePanel';
import { HubSearchableCombobox } from '../../components/HubSearchableCombobox';
import type { HubComboboxOption } from '../../components/HubSearchableCombobox';
import { HubCancelButton } from '../../components/HubCancelButton';
import { hubClinicalCasesApi, hubEncountersApi, type HubClinicalCase, type DayBoardItem } from '../../api/hubClinicalApi';
import {
  parseOpenClinicalPresenceConflict,
  type OpenClinicalPresenceConflict,
} from '../../utils/petOpenClinicalPresence';
import '../agenda/new-appointment-modal.css';
import './StartEncounterModal.css';

type StartOpts = {
  hub_case_id?: string | null;
  create_new_case?: boolean;
  new_case_title?: string | null;
};

type Props = {
  open: boolean;
  clinicId: string;
  item: DayBoardItem | null;
  onClose: () => void;
  onStart: (item: DayBoardItem, opts: StartOpts) => Promise<void>;
  starting: boolean;
  onPresenceConflict?: (conflict: OpenClinicalPresenceConflict) => void;
};

function formatTime(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

const StartEncounterModal: React.FC<Props> = ({
  open,
  clinicId,
  item,
  onClose,
  onStart,
  starting,
  onPresenceConflict,
}) => {
  const [activeCases, setActiveCases] = useState<HubClinicalCase[]>([]);
  const [loadingCases, setLoadingCases] = useState(false);
  const [caseMode, setCaseMode] = useState<'existing' | 'new'>('new');
  const [selectedCaseId, setSelectedCaseId] = useState('');
  const [newCaseTitle, setNewCaseTitle] = useState('');
  const onCloseRef = useRef(onClose);
  const onPresenceConflictRef = useRef(onPresenceConflict);
  onCloseRef.current = onClose;
  onPresenceConflictRef.current = onPresenceConflict;

  const petId = item?.pet_id ?? null;
  const isEmergency =
    item?.appointment_kind === 'clinical_emergency' ||
    (item?.kind === 'appointment_slot' && !petId);

  useEffect(() => {
    if (!open || !item) {
      setActiveCases([]);
      setCaseMode('new');
      setSelectedCaseId('');
      setNewCaseTitle('');
      return;
    }
    if (!petId || !clinicId) {
      setActiveCases([]);
      setCaseMode('new');
      setSelectedCaseId('');
      setNewCaseTitle(item.title ?? item.notes ?? item.chief_complaint ?? '');
      return;
    }
    setLoadingCases(true);
    let cancelled = false;
    void hubEncountersApi
      .openPresence(clinicId, petId, { excludeAppointmentId: item.appointment_id ?? undefined })
      .then((r) => {
        if (cancelled) return;
        const conflict = parseOpenClinicalPresenceConflict(r.presence);
        if (conflict && onPresenceConflictRef.current) {
          onPresenceConflictRef.current(conflict);
          onCloseRef.current();
          return;
        }
        return hubClinicalCasesApi.list(clinicId, { petId: petId ?? undefined });
      })
      .then((r) => {
        if (cancelled || !r) return;
        const rows = (r.cases ?? []).filter((c) => c.status === 'active' || c.status === 'monitoring');
        setActiveCases(rows);
        // Com casos ativos, força escolha explícita (existente vs novo) — evita colar
        // no único caso genérico ("Atendimento avulso") sem o usuário perceber.
        setCaseMode(rows.length > 0 ? 'existing' : 'new');
        setSelectedCaseId('');
        const suggested =
          (item.title && item.title.trim()) ||
          item.notes ||
          item.chief_complaint ||
          item.service_type?.name ||
          '';
        setNewCaseTitle(suggested);
      })
      .catch(() => {
        if (cancelled) return;
        void hubClinicalCasesApi
          .list(clinicId, { petId: petId ?? undefined })
          .then((r) => {
            if (cancelled) return;
            const rows = (r.cases ?? []).filter((c) => c.status === 'active' || c.status === 'monitoring');
            setActiveCases(rows);
            setCaseMode(rows.length > 0 ? 'existing' : 'new');
            setSelectedCaseId('');
            const suggested =
              (item.title && item.title.trim()) ||
              item.notes ||
              item.chief_complaint ||
              item.service_type?.name ||
              '';
            setNewCaseTitle(suggested);
          })
          .catch(() => {
            if (!cancelled) setActiveCases([]);
          });
      })
      .finally(() => {
        if (!cancelled) setLoadingCases(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, item, petId, clinicId]);

  const caseOptions: HubComboboxOption[] = useMemo(
    () =>
      activeCases.map((c) => ({
        value: c.id,
        label: c.status === 'monitoring' ? `${c.title} · monitoramento` : c.title,
      })),
    [activeCases],
  );

  const needsCasePick = caseMode === 'existing' && activeCases.length > 0 && !selectedCaseId;

  const canStart = !starting && !loadingCases && !needsCasePick;

  const petName = item?.pet?.name ?? (isEmergency ? 'A identificar' : 'Sem pet');
  const tutorName = item?.guardian?.full_name ?? (isEmergency ? 'A identificar' : '—');
  const profName = item?.staff_member?.full_name ?? 'Sem responsável — quem iniciar assume';
  const svcName = item?.service_type?.name ?? item?.title ?? 'Consulta';
  const time = formatTime(item?.starts_at ?? item?.started_at ?? undefined);
  const complaint = item?.notes ?? item?.chief_complaint ?? null;
  const petMeta = [item?.pet?.species, item?.pet?.breed].filter(Boolean).join(' · ');

  const handleConfirm = () => {
    if (!item || !canStart) return;
    let opts: StartOpts = {};
    if (petId) {
      if (caseMode === 'existing') {
        opts = { hub_case_id: selectedCaseId || null };
      } else {
        // 'new' (e legado 'auto'): sempre cria caso com o título informado / do agendamento.
        const suggested =
          newCaseTitle.trim() ||
          complaint ||
          item.title?.trim() ||
          item.service_type?.name ||
          null;
        opts = {
          create_new_case: true,
          new_case_title: suggested,
        };
      }
    }
    void onStart(item, opts).catch(() => {});
  };

  const footer = (
    <>
      <HubCancelButton onClick={onClose} disabled={starting} />
      <button
        type="button"
        className="hub-btn hub-btn--primary nam-intake-footer-primary"
        disabled={!canStart}
        onClick={handleConfirm}
      >
        {starting ? (
          'Iniciando…'
        ) : (
          <>
            <Stethoscope size={18} strokeWidth={2} aria-hidden />
            Iniciar atendimento
          </>
        )}
      </button>
    </>
  );

  return (
    <HubSidePanel
      open={open}
      onClose={onClose}
      title="Iniciar atendimento"
      titleIcon={<Stethoscope size={22} strokeWidth={2} aria-hidden />}
      footer={footer}
    >
      <div className="start-enc">
        {isEmergency && !petId ? (
          <div className="start-enc__callout">
            <AlertTriangle size={16} strokeWidth={2} aria-hidden />
            <p>
              Urgência <strong>sem identificação</strong>. O atendimento abre sem pet/tutor. Para
              finalizar ou abrir comanda, a identificação será obrigatória.
            </p>
          </div>
        ) : null}

        <section className="start-enc__patient" aria-label="Resumo do atendimento">
          <div className="start-enc__identity">
            <h2 className="start-enc__pet">{petName}</h2>
            <p className="start-enc__tutor">
              <User size={13} strokeWidth={2} aria-hidden />
              <span>
                {tutorName}
                {petMeta ? ` · ${petMeta}` : ''}
              </span>
            </p>
          </div>

          <div className="start-enc__meta">
            <span className="start-enc__chip">
              <Stethoscope size={13} strokeWidth={2} aria-hidden />
              <span>{svcName}</span>
            </span>
            <span className="start-enc__chip">
              <Clock size={13} strokeWidth={2} aria-hidden />
              <span>{time}</span>
            </span>
            <span className="start-enc__chip" title={profName}>
              <User size={13} strokeWidth={2} aria-hidden />
              <span>{profName}</span>
            </span>
          </div>

          {complaint ? (
            <div className="start-enc__complaint">
              <span className="start-enc__complaint-label">Queixa principal</span>
              <p className="start-enc__complaint-text">{complaint}</p>
            </div>
          ) : null}
        </section>

        {petId ? (
          <section className="start-enc__case" aria-label="Caso clínico">
            <div className="start-enc__case-head">
              <p className="start-enc__case-title">Caso clínico</p>
              {!loadingCases && activeCases.length > 0 ? (
                <span className="start-enc__case-count">
                  {activeCases.length === 1 ? '1 caso ativo' : `${activeCases.length} casos ativos`}
                </span>
              ) : null}
            </div>

            {loadingCases ? (
              <p className="start-enc__loading" aria-busy="true">
                <Loader2 size={16} strokeWidth={2} className="nam-field-shell__spin" aria-hidden />
                Verificando casos ativos…
              </p>
            ) : (
              <>
                {activeCases.length > 0 ? (
                  <div className="start-enc__seg" role="radiogroup" aria-label="Vínculo do caso clínico">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={caseMode === 'existing'}
                      className={`start-enc__seg-btn${caseMode === 'existing' ? ' start-enc__seg-btn--on' : ''}`}
                      onClick={() => setCaseMode('existing')}
                    >
                      <Folder size={15} strokeWidth={2} aria-hidden />
                      Caso existente
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={caseMode === 'new'}
                      className={`start-enc__seg-btn${caseMode === 'new' ? ' start-enc__seg-btn--on' : ''}`}
                      onClick={() => setCaseMode('new')}
                    >
                      <FolderPlus size={15} strokeWidth={2} aria-hidden />
                      Novo caso
                    </button>
                  </div>
                ) : (
                  <p className="start-enc__hint">Nenhum caso ativo neste pet. Um novo caso será criado.</p>
                )}

                {caseMode === 'existing' && activeCases.length > 0 ? (
                  <div className="nam-field">
                    <label className="nam-label" htmlFor="start-enc-case">
                      Selecione o caso
                    </label>
                    <HubSearchableCombobox
                      id="start-enc-case"
                      className="hub-combobox--clientes"
                      options={caseOptions}
                      value={selectedCaseId}
                      onChange={setSelectedCaseId}
                      placeholder="Selecionar caso…"
                      allowCreate={false}
                    />
                    {needsCasePick ? (
                      <p className="start-enc__hint start-enc__hint--warn start-enc__hint--after-field">
                        Escolha o caso para iniciar o atendimento.
                      </p>
                    ) : null}
                  </div>
                ) : null}

                {caseMode === 'new' || activeCases.length === 0 ? (
                  <div className="nam-field">
                    <label className="nam-label" htmlFor="start-enc-new-case-title">
                      Título do caso
                    </label>
                    <input
                      id="start-enc-new-case-title"
                      className="nam-input"
                      value={newCaseTitle}
                      onChange={(e) => setNewCaseTitle(e.target.value)}
                      placeholder="Ex.: dermatite, pós-operatório, tosse…"
                    />
                    <p className="start-enc__hint start-enc__hint--after-field">
                      Aparece na lista de casos do pet. Em branco, usamos a queixa ou o serviço.
                    </p>
                  </div>
                ) : null}
              </>
            )}
          </section>
        ) : null}
      </div>
    </HubSidePanel>
  );
};

export default StartEncounterModal;
