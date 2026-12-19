import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth, getStoredClinicId, usePermissions, type AppRole } from '@petimi/web-core';
import { hubGuardiansApi, type HubGuardian } from '../api/hubGuardiansApi';
import {
  hubPetsApi,
  shouldOpenPetDeathReview,
  type HubPet,
  type HubPetDeathPending,
} from '../api/hubPetsApi';
import { useAlert } from '../components/AlertProvider';
import { HubLoading, HubRefreshingBanner } from '../components/HubLoading';
import { useKeepContentLoad } from '../hooks/useKeepContentLoad';
import { redirectAwayFromHub } from '../utils/redirectAwayFromHub';
import './clientes/clientes.css';
import './clientes/clientes-drawer.css';
import './pets/pets-page.css';
import './hub-compact-listings.css';
import { PetsMetricsRow } from './pets/PetsMetricsRow';
import { PetsToolbar } from './pets/PetsToolbar';
import { PetsTable } from './pets/PetsTable';
import { PetsPagination } from './pets/PetsPagination';
import PetDrawer from './pets/PetDrawer';
import { emptyPetForm, type PetFormValues } from './pets/PetFormValues';
import { getSelectedUnitId } from '../utils/useSelectedUnitId';
import { resolvePetBodyPorteForApi } from '../data/breedDefaultSizeTier';
import type { CoatTypeValue, PetBodyPorteValue } from '../utils/hubServiceTypesPricingMatrix';
import { RegisterPetDeathModal } from './pets/RegisterPetDeathModal';
import { PetDeathReviewPanel } from './pets/PetDeathReviewPanel';
import { hasValidPetDeath, type PetSituationFilter } from './pets/petDeath';

type PanelMode = 'create' | 'detail' | 'edit';

function useDebounced<T>(value: T, ms: number): T {
  const [d, setD] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setD(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return d;
}

function petToForm(p: HubPet): PetFormValues {
  const st = (p as HubPet & { size_tier?: PetBodyPorteValue }).size_tier;
  const sizeOk = st && (['mini', 'pequeno', 'medio', 'grande', 'gigante'] as const).includes(st as PetBodyPorteValue);
  return {
    name: p.name,
    species: p.species,
    breed: p.breed || '',
    isSRD: !(p.breed && String(p.breed).trim()),
    sex: (p.sex as PetFormValues['sex']) || '',
    birth_date: p.birth_date || '',
    notes: p.notes || '',
    behaviorTags: p.behavior_tags ?? [],
    neutered: p.neutered === true ? 'Y' : p.neutered === false ? 'N' : '',
    size_tier: sizeOk ? (st as PetFormValues['size_tier']) : '',
    coat_color: p.coat_color || '',
    coat_type: p.coat_type ? (p.coat_type as CoatTypeValue) : '',
    external_microchip: p.external_microchip || '',
    primary_guardian_id: p.primary_guardian?.guardian_id || '',
    secondary_guardian_id: p.secondary_guardian?.guardian_id || '',
  };
}

const HubPetsPage: React.FC = () => {
  const navigate = useNavigate();
  const { showError, showSuccess, showConfirm } = useAlert();
  const { user, role: authRole } = useAuth();
  const { loading: permLoading, hasPermission } = usePermissions();
  const [searchParams] = useSearchParams();

  const clinicId = getStoredClinicId();
  const unitId = getSelectedUnitId();
  const canWrite = hasPermission('hub.pets.write');

  const { loading, refreshing, begin, succeed, finish } = useKeepContentLoad(clinicId);
  const [guardians, setGuardians] = useState<HubGuardian[]>([]);
  const [pets, setPets] = useState<HubPet[]>([]);
  const [searchQ, setSearchQ] = useState('');
  const debouncedQ = useDebounced(searchQ, 350);
  const [speciesFilter, setSpeciesFilter] = useState('');
  const [tutorFilter, setTutorFilter] = useState('');
  const [situationFilter, setSituationFilter] = useState<PetSituationFilter>('active');
  const [deathPet, setDeathPet] = useState<HubPet | null>(null);
  const [deathReview, setDeathReview] = useState<{
    petName: string;
    pending: HubPetDeathPending;
  } | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [panelMode, setPanelMode] = useState<PanelMode>('create');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<PetFormValues>(emptyPetForm);
  const [submitting, setSubmitting] = useState(false);

  const accessAllowed = hasPermission('hub.pets.read');

  const loadGuardians = useCallback(async () => {
    if (!clinicId) return;
    const res = await hubGuardiansApi.list(clinicId, true);
    setGuardians(res.guardians || []);
  }, [clinicId]);

  const loadPets = useCallback(async () => {
    if (!clinicId) return;
    begin();
    try {
      const res = await hubPetsApi.list(clinicId, true, situationFilter);
      setPets(res.pets || []);
      succeed();
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Erro ao carregar pets');
    } finally {
      finish();
    }
  }, [clinicId, situationFilter, showError, begin, succeed, finish]);

  useEffect(() => {
    if (permLoading) return;
    if (!accessAllowed) {
      redirectAwayFromHub(authRole as AppRole);
    }
  }, [permLoading, accessAllowed, authRole]);

  useEffect(() => {
    if (!clinicId || !accessAllowed) return;
    void loadGuardians();
  }, [clinicId, accessAllowed, loadGuardians]);

  useEffect(() => {
    if (!clinicId || !accessAllowed) return;
    void loadPets();
  }, [clinicId, accessAllowed, loadPets]);

  /** Links antigos `/hub/pets?guardianId=` abrem o wizard completo. */
  useEffect(() => {
    const g = searchParams.get('guardianId');
    if (!g || !accessAllowed) return;
    navigate(
      `/hub/pets/novo?guardianId=${encodeURIComponent(g)}&returnTo=${encodeURIComponent(`/hub/clientes/${g}?tab=pets`)}`,
      { replace: true },
    );
  }, [searchParams, accessAllowed, navigate]);

  const goToNewPetWizard = useCallback(() => {
    navigate('/hub/pets/novo');
  }, [navigate]);

  const selectedPet = useMemo(
    () => (selectedId ? pets.find((p) => p.id === selectedId) ?? null : null),
    [pets, selectedId]
  );

  const filteredRows = useMemo(() => {
    let list = pets;
    const q = debouncedQ.trim().toLowerCase();
    if (q) {
      list = list.filter((p) => {
        const name = p.name.toLowerCase();
        const species = p.species.toLowerCase();
        const tutor = (p.primary_guardian?.guardian_name || '').toLowerCase();
        const tutor2 = (p.secondary_guardian?.guardian_name || '').toLowerCase();
        const chip = (p.external_microchip || '').toLowerCase().replace(/\s/g, '');
        const petmiId = (p.petmi_pet_id || '').toLowerCase().replace(/\s/g, '');
        const qn = q.replace(/\s/g, '');
        return (
          name.includes(q) ||
          species.includes(q) ||
          tutor.includes(q) ||
          tutor2.includes(q) ||
          (chip && chip.includes(qn)) ||
          petmiId.includes(qn)
        );
      });
    }
    if (speciesFilter) {
      const sf = speciesFilter.trim().toLowerCase();
      list = list.filter((p) => p.species.trim().toLowerCase() === sf);
    }
    if (tutorFilter) {
      list = list.filter(
        (p) =>
          p.primary_guardian?.guardian_id === tutorFilter ||
          p.secondary_guardian?.guardian_id === tutorFilter
      );
    }
    return list;
  }, [pets, debouncedQ, speciesFilter, tutorFilter]);

  useEffect(() => {
    setPage(1);
  }, [debouncedQ, speciesFilter, tutorFilter, situationFilter]);

  const totalFiltered = filteredRows.length;
  const totalPages = Math.max(1, Math.ceil(totalFiltered / pageSize));

  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  const paginatedRows = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredRows.slice(start, start + pageSize);
  }, [filteredRows, page, pageSize]);

  const resetForm = useCallback(() => {
    setEditingId(null);
    setForm(emptyPetForm);
  }, []);

  const openCreate = useCallback(() => {
    setSelectedId(null);
    setPanelMode('create');
    resetForm();
    setDrawerOpen(true);
  }, [resetForm]);

  const selectPet = useCallback((p: HubPet) => {
    setSelectedId(p.id);
    setPanelMode('detail');
    setEditingId(null);
    setDrawerOpen(true);
  }, []);

  const closePanel = useCallback(() => {
    setDrawerOpen(false);
    setSelectedId(null);
    setPanelMode('create');
    resetForm();
  }, [resetForm]);

  const startEditFromDetail = useCallback(() => {
    if (!selectedPet) return;
    setPanelMode('edit');
    setEditingId(selectedPet.id);
    setForm(petToForm(selectedPet));
  }, [selectedPet]);

  const startEditFromTable = useCallback((p: HubPet) => {
    setSelectedId(p.id);
    setPanelMode('edit');
    setEditingId(p.id);
    setForm(petToForm(p));
    setDrawerOpen(true);
  }, []);

  const cancelEdit = useCallback(() => {
    if (selectedPet) {
      setPanelMode('detail');
      setEditingId(null);
    } else {
      closePanel();
    }
  }, [selectedPet, closePanel]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!clinicId || !canWrite) return;
    if (!form.name.trim() || !form.species.trim()) {
      showError('Nome e espécie são obrigatórios');
      return;
    }
    if (!form.primary_guardian_id) {
      showError('Tutor principal é obrigatório');
      return;
    }
    if (!form.isSRD && !form.breed.trim()) {
      showError('Indique a raça ou active SRD.');
      return;
    }
    setSubmitting(true);
    try {
      const sexVal = form.sex === '' ? null : form.sex;
      const sec =
        form.secondary_guardian_id && form.secondary_guardian_id !== form.primary_guardian_id
          ? form.secondary_guardian_id
          : null;

      const sizeTier = resolvePetBodyPorteForApi(
        form.size_tier || '',
        form.species.trim(),
        form.isSRD ? '' : form.breed.trim(),
      );

      if (editingId) {
        await hubPetsApi.update(editingId, {
          clinic_id: clinicId,
          name: form.name.trim(),
          species: form.species.trim(),
          breed: form.isSRD ? null : form.breed.trim() || null,
          sex: sexVal,
          birth_date: form.birth_date.trim() || null,
          notes: form.notes.trim() || null,
          behavior_tags: form.behaviorTags.length ? form.behaviorTags : null,
          behavior_tags_mode: 'replace',
          neutered: form.neutered === 'Y' ? true : form.neutered === 'N' ? false : null,
          profile_source: 'pets_form',
          size_tier: sizeTier,
          coat_color: form.coat_color.trim() || null,
          coat_type: form.coat_type || null,
          external_microchip: form.external_microchip.trim() || null,
          primary_guardian_id: form.primary_guardian_id,
          secondary_guardian_id: sec,
        });
        showSuccess('Pet atualizado');
        setPanelMode('detail');
        setEditingId(null);
        await loadPets();
      } else {
        const { pet } = await hubPetsApi.create({
          clinic_id: clinicId,
          name: form.name.trim(),
          species: form.species.trim(),
          breed: form.isSRD ? null : form.breed.trim() || null,
          sex: sexVal,
          birth_date: form.birth_date.trim() || undefined,
          notes: form.notes.trim() || null,
          behavior_tags: form.behaviorTags.length ? form.behaviorTags : null,
          behavior_tags_mode: 'replace',
          neutered: form.neutered === 'Y' ? true : form.neutered === 'N' ? false : null,
          profile_source: 'pets_form',
          size_tier: sizeTier,
          coat_color: form.coat_color.trim() || null,
          coat_type: form.coat_type || null,
          external_microchip: form.external_microchip.trim() || null,
          primary_guardian_id: form.primary_guardian_id,
          secondary_guardian_id: sec,
        });
        showSuccess('Pet criado');
        setSelectedId(pet.id);
        setPanelMode('detail');
        setEditingId(null);
        setForm(emptyPetForm);
        await loadPets();
      }
    } catch (err: unknown) {
      showError((err as Error)?.message || 'Erro ao salvar');
    } finally {
      setSubmitting(false);
    }
  };

  const handleArchive = (p: HubPet) => {
    if (!clinicId || !canWrite) return;
    showConfirm(`Arquivar o pet "${p.name}"?`, () => {
      void (async () => {
        try {
          await hubPetsApi.update(p.id, { clinic_id: clinicId, archived: true });
          showSuccess('Pet arquivado');
          if (selectedId === p.id) closePanel();
          if (editingId === p.id) resetForm();
          await loadPets();
        } catch (err: unknown) {
          showError((err as Error)?.message || 'Erro ao arquivar');
        }
      })();
    }, 'Arquivar');
  };

  const handleRegisterDeath = (p: HubPet) => {
    if (!clinicId || !canWrite) return;
    if (hasValidPetDeath(p)) {
      showError('Este pet já possui óbito registrado.');
      return;
    }
    setDeathPet(p);
  };

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  if (!permLoading && !clinicId) {
    return (
      <div className="hub-clientes" style={{ padding: 24 }}>
        <p className="hub-clientes__muted">
          Selecione ou aceda a uma clínica para gerir pets (PetMi Hub). Inicie sessão no PetMi Shift e escolha uma
          clínica, depois volte ao Hub.
        </p>
      </div>
    );
  }

  if (permLoading || !accessAllowed) {
    return (
      <div className="hub-clientes" style={{ padding: 24 }}>
        <HubLoading variant="block" />
      </div>
    );
  }

  return (
    <div className="hub-clientes hub-pets-page hub-clientes-page--full-width">
      <div className="hub-clientes__main">
        <PetsMetricsRow pets={pets} loading={loading && pets.length === 0} />

        <PetsToolbar
          searchQ={searchQ}
          onSearchChange={setSearchQ}
          speciesFilter={speciesFilter}
          onSpeciesFilterChange={setSpeciesFilter}
          tutorFilter={tutorFilter}
          onTutorFilterChange={setTutorFilter}
          situationFilter={situationFilter}
          onSituationFilterChange={setSituationFilter}
          pets={pets}
          guardians={guardians}
          onNewPet={goToNewPetWizard}
          onQuickCreate={openCreate}
        />

        <HubRefreshingBanner show={refreshing} label="Atualizando lista…" />
        {loading && pets.length === 0 ? (
          <HubLoading variant="block" label="Carregando lista…" />
        ) : (
          <>
            <PetsTable
              rows={paginatedRows}
              selectedId={selectedId}
              onSelect={selectPet}
              onEdit={startEditFromTable}
              onArchive={handleArchive}
              onRegisterDeath={handleRegisterDeath}
              canWrite={canWrite}
            />
            <PetsPagination
              page={page}
              pageSize={pageSize}
              total={totalFiltered}
              onPageChange={setPage}
              onPageSizeChange={(n) => {
                setPageSize(n);
                setPage(1);
              }}
            />
          </>
        )}
      </div>

      <PetDrawer
        open={drawerOpen}
        onClose={closePanel}
        mode={panelMode}
        canWrite={canWrite}
        form={form}
        onFormChange={setForm}
        onSubmit={handleSubmit}
        submitting={submitting}
        guardians={guardians}
        pet={selectedPet}
        editingId={editingId}
        onStartEdit={startEditFromDetail}
        onOpenInNewPage={() => selectedPet && navigate(`/hub/pets/${selectedPet.id}`)}
        onArchive={canWrite && selectedPet ? () => handleArchive(selectedPet) : undefined}
        onRegisterDeath={
          canWrite && selectedPet && !hasValidPetDeath(selectedPet)
            ? () => handleRegisterDeath(selectedPet)
            : undefined
        }
        onCancelEdit={cancelEdit}
        clinicId={clinicId}
        unitId={unitId}
        canCreateReceivable={hasPermission('hub.receivables.create')}
      />

      <RegisterPetDeathModal
        open={Boolean(deathPet)}
        onClose={() => setDeathPet(null)}
        clinicId={clinicId || ''}
        pet={deathPet}
        onRegistered={async (res) => {
          const name = deathPet?.name || res.pet?.name || 'Pet';
          if (deathPet && selectedId === deathPet.id) closePanel();
          setDeathPet(null);
          await loadPets();
          if (shouldOpenPetDeathReview(res.pending) && res.pending) {
            setDeathReview({ petName: name, pending: res.pending });
          }
        }}
      />

      <PetDeathReviewPanel
        open={Boolean(deathReview)}
        onClose={() => setDeathReview(null)}
        petName={deathReview?.petName || 'Pet'}
        pending={deathReview?.pending ?? null}
        clinicId={clinicId || ''}
      />
    </div>
  );
};

export default HubPetsPage;
