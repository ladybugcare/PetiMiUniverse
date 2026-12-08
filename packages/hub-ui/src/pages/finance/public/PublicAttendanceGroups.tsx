import React from 'react';
import { sizeTierLabelPt } from '../../orcamentos/hubQuoteViewUtils';
import {
  groupPublicAttendanceItems,
  petInitials,
  type PublicAttendanceItem,
} from '../publicAttendanceGroups';
import type { HubPublicComandaPet } from '../../../api/hubComandaApi';

function formatBrl(n: number) {
  return Number(n || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function PetAvatar({ pet }: { pet: HubPublicComandaPet }) {
  const url = pet.avatar_url?.trim();
  if (url) {
    return (
      <span className="hub-public-quote__pet-avatar hub-public-quote__pet-avatar--img">
        <img src={url} alt="" />
      </span>
    );
  }
  return (
    <span className="hub-public-quote__pet-avatar" aria-hidden>
      {petInitials(pet.name)}
    </span>
  );
}

function petMeta(pet: HubPublicComandaPet): string {
  return (
    [pet.species || null, pet.breed?.trim() || null, pet.size_tier ? sizeTierLabelPt(pet.size_tier) : null]
      .filter(Boolean)
      .join(' · ') || ''
  );
}

function ItemRow({ item }: { item: PublicAttendanceItem }) {
  const qty = Number(item.quantity ?? 0);
  const unit = Number(item.unit_amount ?? 0);
  const discount = Number(item.discount_amount ?? 0);
  const showBreakdown = qty > 1 || discount > 0.009;

  return (
    <li className="hub-public-quote__att-item">
      <div className="hub-public-quote__att-item-main">
        <span className="hub-public-quote__att-item-title">{item.description}</span>
        {showBreakdown ? (
          <span className="hub-public-quote__att-item-meta">
            {qty > 1 ? `${qty} × ${formatBrl(unit)}` : null}
            {qty > 1 && discount > 0.009 ? ' · ' : null}
            {discount > 0.009 ? `Desconto ${formatBrl(discount)}` : null}
          </span>
        ) : null}
      </div>
      <strong className="hub-public-quote__att-item-total">{formatBrl(Number(item.line_total))}</strong>
    </li>
  );
}

export type PublicAttendanceGroupsProps = {
  items: PublicAttendanceItem[];
  pets: HubPublicComandaPet[];
};

export const PublicAttendanceGroups: React.FC<PublicAttendanceGroupsProps> = ({ items, pets }) => {
  const groups = groupPublicAttendanceItems(items, pets);

  if (groups.length === 0) {
    return <p className="hub-public-quote__muted">Sem itens.</p>;
  }

  const onlyProducts = groups.length === 1 && groups[0]?.pet === null;

  return (
    <div className="hub-public-quote__attendance">
      <h2 className="hub-public-quote__section-title">
        {onlyProducts ? 'Produtos' : 'Detalhes do atendimento'}
      </h2>
      {groups.map((g) => (
        <section key={g.key} className="hub-public-quote__att-group">
          {g.pet ? (
            <header className="hub-public-quote__att-pet">
              <PetAvatar pet={g.pet} />
              <div className="hub-public-quote__att-pet-text">
                <h3 className="hub-public-quote__att-pet-name">{g.pet.name}</h3>
                {petMeta(g.pet) ? (
                  <p className="hub-public-quote__att-pet-meta">{petMeta(g.pet)}</p>
                ) : null}
              </div>
            </header>
          ) : (
            <header className="hub-public-quote__att-pet hub-public-quote__att-pet--none">
              <h3 className="hub-public-quote__att-pet-name">
                {onlyProducts ? 'Itens' : 'Produtos e itens avulsos'}
              </h3>
            </header>
          )}
          <ul className="hub-public-quote__att-list">
            {g.items.map((it) => (
              <ItemRow key={it.id} item={it} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
};

export default PublicAttendanceGroups;
