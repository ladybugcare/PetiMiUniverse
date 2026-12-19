import React from 'react';
import { Star } from 'lucide-react';
import type { HubPet } from '../../api/hubPetsApi';
import { HubPetAvatar } from '../../components/HubPetAvatar';
import { PetTableActions } from './PetTableActions';
import { petAgeLabel } from './petAge';
import { petSituationLabel } from './petDeath';

interface PetsTableProps {
  rows: HubPet[];
  selectedId: string | null;
  onSelect: (p: HubPet) => void;
  onEdit: (p: HubPet) => void;
  onArchive: (p: HubPet) => void;
  onRegisterDeath?: (p: HubPet) => void;
  canWrite: boolean;
}

export const PetsTable: React.FC<PetsTableProps> = ({
  rows,
  selectedId,
  onSelect,
  onEdit,
  onArchive,
  onRegisterDeath,
  canWrite,
}) => {
  return (
    <>
      <div className="hub-clientes__table-wrap hub-clientes__table-wrap--desktop">
        <table className="hub-clientes__table">
          <thead>
            <tr>
              <th>Pet</th>
              <th>Tutor</th>
              <th>Espécie / Raça</th>
              <th>Idade</th>
              <th>Último atendimento</th>
              <th className="hub-clientes__th-status">Situação</th>
              <th className="hub-clientes__th-actions">Ações</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={7} className="hub-clientes__muted" style={{ textAlign: 'center', padding: 28 }}>
                  Nenhum pet encontrado com os filtros actuais.
                </td>
              </tr>
            ) : (
              rows.map((p) => {
                const active = !p.deleted_at && !(p.deceased_at && !p.death_invalidated_at);
                return (
                  <tr
                    key={p.id}
                    className={selectedId === p.id ? 'hub-clientes__row--selected' : undefined}
                    onClick={() => onSelect(p)}
                  >
                    <td>
                      <div className="hub-clientes__tutor-cell">
                        <HubPetAvatar
                          name={p.name}
                          avatarUrl={p.avatar_url}
                          className="hub-clientes__avatar hub-pets-table-avatar"
                        />
                        <div>
                          <div className="hub-pets-name-with-star">
                            <button
                              type="button"
                              className="hub-clientes__tutor-name"
                              onClick={(e) => {
                                e.stopPropagation();
                                onSelect(p);
                              }}
                            >
                              {p.name}
                            </button>
                            <Star size={14} className="hub-pets-star" fill="currentColor" strokeWidth={0} aria-hidden />
                          </div>
                        </div>
                      </div>
                    </td>
                    <td>
                      <div style={{ fontSize: 13 }}>{p.primary_guardian?.guardian_name || '—'}</div>
                    </td>
                    <td>
                      <div style={{ fontSize: 13 }}>{p.species}</div>
                      {p.breed ? (
                        <div className="hub-clientes__muted" style={{ fontSize: 12, marginTop: 2 }}>
                          {p.breed}
                        </div>
                      ) : null}
                    </td>
                    <td>
                      <span style={{ fontSize: 13 }}>{petAgeLabel(p.birth_date)}</span>
                    </td>
                    <td>
                      <span className="hub-clientes__muted">—</span>
                      <div className="hub-clientes__muted" style={{ fontSize: 11, marginTop: 2 }}>
                        Sem dados de agenda
                      </div>
                    </td>
                    <td className="hub-clientes__td-status">
                      <span
                        className={`hub-clientes__pill ${active ? 'hub-clientes__pill--active' : 'hub-clientes__pill--inactive'}`}
                      >
                        {petSituationLabel(p)}
                      </span>
                    </td>
                    <td className="hub-clientes__td-actions" onClick={(e) => e.stopPropagation()}>
                      {canWrite ? (
                        <div className="hub-clientes__td-actions-inner">
                          <PetTableActions
                            onEdit={() => onEdit(p)}
                            onArchive={() => onArchive(p)}
                            onRegisterDeath={onRegisterDeath ? () => onRegisterDeath(p) : undefined}
                          />
                        </div>
                      ) : (
                        <span className="hub-clientes__muted">—</span>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <div className="hub-clientes__mobile-list" aria-label="Lista de pets">
        {rows.length === 0 ? (
          <p className="hub-clientes__muted hub-clientes__mobile-list-empty">
            Nenhum pet encontrado com os filtros actuais.
          </p>
        ) : (
          rows.map((p) => {
            const active = !p.deleted_at && !(p.deceased_at && !p.death_invalidated_at);
            const speciesBreed = [p.species, p.breed].filter(Boolean).join(' · ');
            return (
              <button
                key={p.id}
                type="button"
                className={`hub-clientes__mobile-card${selectedId === p.id ? ' hub-clientes__mobile-card--selected' : ''}`}
                onClick={() => onSelect(p)}
              >
                <div className="hub-clientes__mobile-card-top">
                  <HubPetAvatar
                    name={p.name}
                    avatarUrl={p.avatar_url}
                    className="hub-clientes__avatar hub-pets-table-avatar"
                  />
                  <div className="hub-clientes__mobile-card-main">
                    <span className="hub-clientes__mobile-card-name hub-pets-name-with-star">
                      {p.name}
                      <Star size={14} className="hub-pets-star" fill="currentColor" strokeWidth={0} aria-hidden />
                    </span>
                    <span className="hub-clientes__muted hub-clientes__mobile-card-contact">
                      {p.primary_guardian?.guardian_name || 'Sem tutor'}
                    </span>
                  </div>
                  <span
                    className={`hub-clientes__pill ${active ? 'hub-clientes__pill--active' : 'hub-clientes__pill--inactive'}`}
                  >
                    {petSituationLabel(p)}
                  </span>
                </div>
                <div className="hub-clientes__mobile-card-foot">
                  <span className="hub-clientes__muted hub-clientes__mobile-card-pets" style={{ marginLeft: 0 }}>
                    {speciesBreed || '—'}
                  </span>
                  <span className="hub-clientes__muted" style={{ fontSize: 12 }}>
                    {petAgeLabel(p.birth_date)}
                  </span>
                  {canWrite ? (
                    <span
                      className="hub-clientes__mobile-card-pets"
                      onClick={(e) => e.stopPropagation()}
                      onKeyDown={(e) => e.stopPropagation()}
                      role="presentation"
                    >
                      <PetTableActions
                        onEdit={() => onEdit(p)}
                        onArchive={() => onArchive(p)}
                        onRegisterDeath={onRegisterDeath ? () => onRegisterDeath(p) : undefined}
                      />
                    </span>
                  ) : null}
                </div>
              </button>
            );
          })
        )}
      </div>
    </>
  );
};
