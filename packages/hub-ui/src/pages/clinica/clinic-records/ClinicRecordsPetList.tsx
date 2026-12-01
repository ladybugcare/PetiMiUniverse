import React, { useMemo } from 'react';
import { Search, X } from 'lucide-react';
import type { HubPet } from '../../../api/hubPetsApi';
import { HubSearchableCombobox } from '../../../components/HubSearchableCombobox';
import type { HubComboboxOption } from '../../../components/HubSearchableCombobox';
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

/** Separa `[Demo Clínica] Cacau` → nome legível + contexto curto. */
function splitPetListLabel(name: string): { primary: string; context: string | null } {
  const trimmed = name.trim();
  const match = trimmed.match(/^\[([^\]]+)\]\s*(.+)$/);
  if (match?.[1] && match[2]) {
    return { primary: match[2].trim(), context: match[1].trim() };
  }
  return { primary: trimmed || 'Sem nome', context: null };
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

  const situationFilterOptions = useMemo(
    (): HubComboboxOption[] => [
      { value: 'all', label: 'Todas as situações' },
      { value: 'active', label: 'Ativos' },
      { value: 'deceased', label: 'Falecidos' },
      { value: 'archived', label: 'Arquivados' },
    ],
    [],
  );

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
            placeholder="Pet ou tutor…"
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            aria-label="Buscar pet ou tutor"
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

        <div className="hub-clinic-records__situation">
          <HubSearchableCombobox
            id="hub-clinic-records-situation"
            className="hub-combobox--clientes hub-clinic-records__situation-combo"
            options={situationFilterOptions}
            value={situationFilter}
            onChange={(v) =>
              onSituationFilterChange((v || 'all') as PetSituationFilter)
            }
            placeholder="Situação"
            searchPlaceholder="Buscar…"
            allowCreate={false}
            clearable={false}
            ariaLabel="Situação"
          />
        </div>
      </div>

      {loading ? (
        <p className="hub-clientes__muted hub-clinic-records__queue-empty">Carregando pets…</p>
      ) : pets.length === 0 ? (
        <p className="hub-clientes__muted hub-clinic-records__queue-empty">
          {hasQuery ? 'Nenhum pet encontrado com esse nome ou tutor.' : 'Nenhum pet nesta situação.'}
        </p>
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
                  type="button"
                  className={[
                    'hub-clinic-records__queue-item',
                    selected ? 'hub-clinic-records__queue-item--selected' : '',
                    deceased ? 'hub-clinic-records__queue-item--deceased' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  onClick={() => onSelect(pet.id)}
                  aria-current={selected ? 'true' : undefined}
                  title={pet.name}
                >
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
