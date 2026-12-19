import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import type { HubPet } from '../../../api/hubPetsApi';
import { HubPetAvatar } from '../../../components/HubPetAvatar';
import { petAgeDetailedLabel } from '../../pets/petAge';
import {
  hasValidPetDeath,
  type PetSituationFilter,
} from '../../pets/petDeath';

type Props = {
  pets: HubPet[];
  selectedId: string;
  search: string;
  onSearchChange: (value: string) => void;
  situationFilter: PetSituationFilter;
  onSituationFilterChange: (value: PetSituationFilter) => void;
  onSelect: (petId: string) => void;
  loading?: boolean;
};

const SITUATION_FILTERS: Array<{ id: PetSituationFilter; label: string }> = [
  { id: 'all', label: 'Todas' },
  { id: 'active', label: 'Ativos' },
  { id: 'deceased', label: 'Falecidos' },
  { id: 'archived', label: 'Arquivados' },
];

/** Separa `[Demo Clínica] Cacau` → nome legível + contexto curto. */
function splitPetListLabel(name: string): { primary: string; context: string | null } {
  const trimmed = name.trim();
  const match = trimmed.match(/^\[([^\]]+)\]\s*(.+)$/);
  if (match?.[1] && match[2]) {
    return { primary: match[2].trim(), context: match[1].trim() };
  }
  return { primary: trimmed || 'Sem nome', context: null };
}

function useNarrowRecordsLayout(): boolean {
  const [narrow, setNarrow] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(max-width: 960px)').matches,
  );

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 960px)');
    const sync = () => setNarrow(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  return narrow;
}

const ClinicRecordsPetList: React.FC<Props> = ({
  pets,
  selectedId,
  search,
  onSearchChange,
  situationFilter,
  onSituationFilterChange,
  onSelect,
  loading,
}) => {
  const hasQuery = search.trim().length > 0;
  const narrow = useNarrowRecordsLayout();
  const [listExpanded, setListExpanded] = useState(true);
  const selectedItemRef = useRef<HTMLButtonElement | null>(null);
  const selectedPet = pets.find((pet) => pet.id === selectedId);
  const collapsed = narrow && Boolean(selectedId) && !listExpanded;

  useEffect(() => {
    if (narrow && selectedId) setListExpanded(false);
    if (!narrow) setListExpanded(true);
  }, [narrow, selectedId]);

  useEffect(() => {
    if (collapsed) return;
    selectedItemRef.current?.scrollIntoView({ block: 'nearest' });
  }, [collapsed, selectedId, pets.length]);

  const situationFilterOptions = useMemo(() => SITUATION_FILTERS, []);

  const handleSelect = (petId: string) => {
    onSelect(petId);
    if (narrow) setListExpanded(false);
  };

  if (collapsed && selectedPet) {
    const { primary } = splitPetListLabel(selectedPet.name);
    const guardian = selectedPet.primary_guardian?.guardian_name;
    return (
      <div className="hub-clinic-records__queue hub-clinic-records__queue--collapsed">
        <div className="hub-clinic-records__queue-switch">
          <HubPetAvatar
            name={primary}
            avatarUrl={selectedPet.avatar_url}
            className="hub-clinic-records__avatar"
          />
          <div className="hub-clinic-records__queue-text">
            <span className="hub-clinic-records__queue-pet">{primary}</span>
            {guardian ? (
              <span className="hub-clinic-records__queue-guardian">{guardian}</span>
            ) : null}
          </div>
          <button
            type="button"
            className="hub-clientes__btn hub-clientes__btn--ghost hub-clientes__btn--sm"
            onClick={() => setListExpanded(true)}
          >
            Trocar pet
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="hub-clinic-records__queue">
      <div className="hub-clinic-records__queue-head">
        <h2 className="hub-clinic-records__queue-title">
          Pets
          {!loading && pets.length > 0 ? (
            <span className="hub-clinic-records__queue-count">{pets.length}</span>
          ) : null}
        </h2>

        <div className="hub-clinic-records__search">
          <Search size={16} aria-hidden className="hub-clinic-records__search-icon" />
          <input
            type="search"
            placeholder="Pet, tutor ou espécie…"
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && hasQuery) {
                e.preventDefault();
                onSearchChange('');
              }
            }}
            aria-label="Buscar pet, tutor ou espécie"
            autoComplete="off"
          />
          {hasQuery ? (
            <button
              type="button"
              className="hub-clinic-records__search-clear"
              onClick={() => onSearchChange('')}
              aria-label="Limpar busca"
            >
              <X size={14} aria-hidden />
            </button>
          ) : null}
        </div>

        <div className="hub-clinic-records__situation" role="group" aria-label="Situação">
          {situationFilterOptions.map((option) => (
            <button
              key={option.id}
              type="button"
              className={[
                'hub-clinic-records__situation-chip',
                situationFilter === option.id ? 'hub-clinic-records__situation-chip--active' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              aria-pressed={situationFilter === option.id}
              onClick={() => onSituationFilterChange(option.id)}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <p className="hub-clientes__muted hub-clinic-records__queue-empty">Carregando pets…</p>
      ) : pets.length === 0 ? (
        <div className="hub-clinic-records__queue-empty">
          <p className="hub-clientes__muted">
            {hasQuery ? 'Nenhum pet encontrado com esse nome, tutor ou espécie.' : 'Nenhum pet nesta situação.'}
          </p>
          {hasQuery ? (
            <button
              type="button"
              className="hub-clientes__btn hub-clientes__btn--ghost hub-clientes__btn--sm"
              onClick={() => onSearchChange('')}
            >
              Limpar busca
            </button>
          ) : situationFilter !== 'all' ? (
            <button
              type="button"
              className="hub-clientes__btn hub-clientes__btn--ghost hub-clientes__btn--sm"
              onClick={() => onSituationFilterChange('all')}
            >
              Ver todas as situações
            </button>
          ) : null}
        </div>
      ) : (
        <ul className="hub-clinic-records__queue-list">
          {pets.map((pet) => {
            const selected = selectedId === pet.id;
            const deceased = hasValidPetDeath(pet);
            const archived = Boolean(pet.deleted_at);
            const { primary, context } = splitPetListLabel(pet.name);
            const age = petAgeDetailedLabel(pet.birth_date ?? null);
            const metaBits = [context, pet.species, age !== '—' ? age : null].filter(Boolean);
            const guardian = pet.primary_guardian?.guardian_name;

            return (
              <li key={pet.id}>
                <button
                  ref={selected ? selectedItemRef : undefined}
                  type="button"
                  className={[
                    'hub-clinic-records__queue-item',
                    selected ? 'hub-clinic-records__queue-item--selected' : '',
                    deceased ? 'hub-clinic-records__queue-item--deceased' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  onClick={() => handleSelect(pet.id)}
                  aria-current={selected ? 'true' : undefined}
                  title={pet.name}
                >
                  <HubPetAvatar
                    name={primary}
                    avatarUrl={pet.avatar_url}
                    className="hub-clinic-records__avatar"
                  />
                  <div className="hub-clinic-records__queue-text">
                    <span className="hub-clinic-records__queue-pet">{primary}</span>
                    {metaBits.length > 0 ? (
                      <span className="hub-clinic-records__queue-meta">{metaBits.join(' · ')}</span>
                    ) : null}
                    {guardian ? (
                      <span className="hub-clinic-records__queue-guardian">{guardian}</span>
                    ) : null}
                    {deceased || archived ? (
                      <span className="hub-clinic-records__queue-badges" aria-label="Situação">
                        {deceased ? (
                          <span className="hub-clinic-records__sit-badge hub-clinic-records__sit-badge--deceased">
                            Falecido
                          </span>
                        ) : null}
                        {archived ? (
                          <span className="hub-clinic-records__sit-badge">Arquivado</span>
                        ) : null}
                      </span>
                    ) : null}
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};

export default ClinicRecordsPetList;
