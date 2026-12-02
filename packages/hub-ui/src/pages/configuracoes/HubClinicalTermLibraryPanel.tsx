import React, { useEffect, useMemo, useState } from 'react';
import { hubClinicalTermTemplatesApi } from '../../api/hubClinicalTermTemplatesApi';
import { useAlert } from '../../components/AlertProvider';
import { HubCheckbox } from '../../components/HubCheckbox';
import { HubSidePanel } from '../../components/HubSidePanel';
import {
  HUB_CLINICAL_TERM_LIBRARY,
  hubClinicalTermLibraryByGroup,
  hubClinicalTermLibraryImportedIds,
  type HubClinicalTermLibraryItem,
} from '../../utils/hubClinicalTermLibrary';
import { CLINICAL_TERM_PREVIEW_VARS, renderClinicalTermBody } from '../../utils/hubClinicalTermTemplates';
import './hub-clinical-terms.css';
import './hub-clinical-term-library.css';

type Props = {
  open: boolean;
  onClose: () => void;
  clinicId: string;
  /** Títulos já cadastrados na clínica (para marcar «já importado»). */
  existingTitles: readonly string[];
  onImported: () => void | Promise<void>;
};

function normalize(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function LibraryPreview({ item }: { item: HubClinicalTermLibraryItem | null }) {
  if (!item) {
    return (
      <div className="hub-ct-preview">
        <p className="hub-ct-preview__badge">Pré-visualização · dados de exemplo</p>
        <p className="hub-ct-preview__body-empty">
          Clique em um modelo da lista para ver o texto aqui.
        </p>
      </div>
    );
  }
  const lines = renderClinicalTermBody(item.body, CLINICAL_TERM_PREVIEW_VARS).split('\n');
  return (
    <div className="hub-ct-preview">
      <p className="hub-ct-preview__badge">Pré-visualização · dados de exemplo</p>
      <div className="hub-ct-preview__sheet" aria-label="Pré-visualização do modelo">
        <h3 className="hub-ct-preview__doc-title">{item.title}</h3>
        <hr className="hub-ct-preview__rule" />
        <div className="hub-ct-preview__body">
          {lines.map((line, i) =>
            line.trim() === '' ? (
              <div key={i} className="hub-ct-preview__blank" aria-hidden />
            ) : (
              <p key={i}>{line}</p>
            ),
          )}
        </div>
        <div className="hub-ct-preview__stamp">
          <div className="hub-ct-preview__stamp-line" />
          <strong>{CLINICAL_TERM_PREVIEW_VARS.vet}</strong>
          <span>CRMV {CLINICAL_TERM_PREVIEW_VARS.crmv}</span>
        </div>
        <div className="hub-ct-preview__guardian-sign">
          <div className="hub-ct-preview__stamp-line" />
          <span>Assinatura do(a) responsável</span>
        </div>
      </div>
    </div>
  );
}

const HubClinicalTermLibraryPanel: React.FC<Props> = ({
  open,
  onClose,
  clinicId,
  existingTitles,
  onImported,
}) => {
  const { showSuccess, showError } = useAlert();
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  const importedIds = useMemo(
    () => hubClinicalTermLibraryImportedIds(existingTitles),
    [existingTitles],
  );

  useEffect(() => {
    if (!open) return;
    setSearch('');
    setSelected(new Set());
    setFocusedId(null);
  }, [open]);

  const groups = useMemo(() => {
    const q = normalize(search.trim());
    return hubClinicalTermLibraryByGroup()
      .map((g) => ({
        ...g,
        items: q
          ? g.items.filter(
              (i) =>
                normalize(i.title).includes(q) ||
                normalize(i.description).includes(q) ||
                normalize(g.group).includes(q),
            )
          : g.items,
      }))
      .filter((g) => g.items.length > 0);
  }, [search]);

  const focused = useMemo(
    () => HUB_CLINICAL_TERM_LIBRARY.find((i) => i.id === focusedId) ?? null,
    [focusedId],
  );

  const visibleSelectableIds = useMemo(
    () => groups.flatMap((g) => g.items).filter((i) => !importedIds.has(i.id)).map((i) => i.id),
    [groups, importedIds],
  );

  const toggle = (id: string, on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const allVisibleSelected =
    visibleSelectableIds.length > 0 && visibleSelectableIds.every((id) => selected.has(id));

  const toggleAllVisible = () =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) visibleSelectableIds.forEach((id) => next.delete(id));
      else visibleSelectableIds.forEach((id) => next.add(id));
      return next;
    });

  const runImport = async () => {
    const items = HUB_CLINICAL_TERM_LIBRARY.filter(
      (i) => selected.has(i.id) && !importedIds.has(i.id),
    );
    if (items.length === 0) return;
    setImporting(true);
    let ok = 0;
    const failed: string[] = [];
    for (const item of items) {
      try {
        await hubClinicalTermTemplatesApi.create({
          clinic_id: clinicId,
          title: item.title,
          category: item.category,
          description: item.description,
          body_text: item.body,
          is_active: true,
        });
        ok += 1;
      } catch {
        failed.push(item.title);
      }
    }
    setImporting(false);
    if (ok > 0) {
      showSuccess(ok === 1 ? '1 termo importado' : `${ok} termos importados`);
      await onImported();
    }
    if (failed.length > 0) {
      showError(`Não foi possível importar: ${failed.join('; ')}`);
      setSelected(new Set(items.filter((i) => failed.includes(i.title)).map((i) => i.id)));
      return;
    }
    onClose();
  };

  return (
    <HubSidePanel
      open={open}
      onClose={() => {
        if (!importing) onClose();
      }}
      size="xl"
      title="Biblioteca de modelos padrão"
      subtitle="Escolha os termos para copiar para a sua clínica. Depois de importar, você pode editar o texto livremente."
      aside={<LibraryPreview item={focused} />}
      footer={
        <button
          type="button"
          className="hub-clientes__btn hub-clientes__btn--primary"
          disabled={importing || selected.size === 0}
          onClick={() => void runImport()}
        >
          {importing
            ? 'Importando…'
            : selected.size === 0
              ? 'Importar selecionados'
              : `Importar ${selected.size} ${selected.size === 1 ? 'termo' : 'termos'}`}
        </button>
      }
    >
      <div className="hub-ctl">
        <p className="hub-ct__hint">
          Modelos genéricos de apoio. Revise o texto com o jurídico/CRMV da clínica antes de usar.
          Campos como valores e datas de diária ficam como <code>________</code> para preencher no
          papel.
        </p>

        <div className="hub-ctl__toolbar">
          <input
            type="search"
            className="hub-clientes__input"
            placeholder="Buscar modelo (ex.: cirurgia, tosa, óbito)…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Buscar modelo"
          />
          <HubCheckbox
            checked={allVisibleSelected}
            indeterminate={!allVisibleSelected && visibleSelectableIds.some((id) => selected.has(id))}
            onChange={toggleAllVisible}
            disabled={visibleSelectableIds.length === 0}
          >
            Selecionar todos
          </HubCheckbox>
        </div>

        {groups.length === 0 ? (
          <p className="hub-clientes__muted">Nenhum modelo encontrado.</p>
        ) : (
          groups.map((g) => (
            <section key={g.group} className="hub-ctl__group">
              <h4 className="hub-ctl__group-title">
                {g.group} <span className="hub-ctl__count">{g.items.length}</span>
              </h4>
              <ul className="hub-ctl__list">
                {g.items.map((item) => {
                  const imported = importedIds.has(item.id);
                  return (
                    <li
                      key={item.id}
                      className={[
                        'hub-ctl__item',
                        focusedId === item.id ? 'hub-ctl__item--focused' : '',
                        imported ? 'hub-ctl__item--imported' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                    >
                      <HubCheckbox
                        checked={imported || selected.has(item.id)}
                        disabled={imported}
                        onChange={(on) => toggle(item.id, on)}
                        ariaLabel={`Selecionar ${item.title}`}
                      />
                      <button
                        type="button"
                        className="hub-ctl__item-main"
                        onClick={() => setFocusedId(item.id)}
                      >
                        <span className="hub-ctl__item-title">{item.title}</span>
                        <span className="hub-ctl__item-desc">{item.description}</span>
                      </button>
                      {imported ? (
                        <span className="hub-clientes__tag">Já importado</span>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))
        )}
      </div>
    </HubSidePanel>
  );
};

export default HubClinicalTermLibraryPanel;
