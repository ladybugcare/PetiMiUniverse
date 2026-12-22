import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, ChevronDown, Copy, ExternalLink, Phone, User } from 'lucide-react';
import {
  microchipIdentityField,
  tutorIdentityFields,
  type EncounterHeaderGuardian,
  type EncounterIdentityField,
} from './encounterHeaderIdentity';

async function writeClipboard(value: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value);
    return;
  }
  const area = document.createElement('textarea');
  area.value = value;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  const ok = document.execCommand('copy');
  document.body.removeChild(area);
  if (!ok) throw new Error('copy failed');
}

function CopyIdentityButton({
  field,
  onCopyError,
}: {
  field: EncounterIdentityField;
  onCopyError?: (message: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timer.current != null) window.clearTimeout(timer.current);
    };
  }, []);

  if (!field.copyValue) return null;

  const copy = async () => {
    try {
      await writeClipboard(field.copyValue as string);
      setCopied(true);
      if (timer.current != null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1600);
    } catch {
      onCopyError?.(`Não foi possível copiar ${field.label.toLowerCase()}.`);
    }
  };

  return (
    <button
      type="button"
      className={`hub-cws-identity-copy${copied ? ' hub-cws-identity-copy--done' : ''}`}
      onClick={() => void copy()}
      aria-label={copied ? `${field.label} copiado` : `Copiar ${field.label}`}
      title={copied ? 'Copiado' : `Copiar ${field.label}`}
    >
      {copied ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
      <span aria-live="polite">{copied ? 'Copiado' : 'Copiar'}</span>
    </button>
  );
}

export function EncounterMicrochip({
  microchip,
  onCopyError,
}: {
  microchip?: string | null;
  onCopyError?: (message: string) => void;
}) {
  const field = microchipIdentityField(microchip);
  if (!field) return null;
  return (
    <span className="hub-cws-header__microchip">
      <span aria-hidden>·</span>
      <span>
        Microchip <strong>{field.display}</strong>
      </span>
      <CopyIdentityButton field={field} onCopyError={onCopyError} />
    </span>
  );
}

export function EncounterTutorDetails({
  guardian,
  petId,
  onCopyError,
}: {
  guardian?: EncounterHeaderGuardian | null;
  petId?: string | null;
  onCopyError?: (message: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const name = guardian?.full_name || '—';
  const fields = tutorIdentityFields(guardian);
  const phoneField = fields.find((field) => field.key === 'phone' && field.copyValue);
  const expandedFields = fields.filter((field) => field.key !== 'phone' || !phoneField);

  if (!guardian) {
    return (
      <p className="hub-cws-header__tutor">
        <User size={15} className="hub-cws-header__tutor-icon" aria-hidden />
        <span>
          Tutor: <strong>{name}</strong>
        </span>
      </p>
    );
  }

  return (
    <div className="hub-cws-header__tutor-block">
      <div className="hub-cws-header__tutor">
        <User size={15} className="hub-cws-header__tutor-icon" aria-hidden />
        <span>
          Tutor: <strong>{name}</strong>
        </span>
        {phoneField ? (
          <span className="hub-cws-header__tutor-phone">
            <Phone size={14} className="hub-cws-header__tutor-icon" aria-hidden />
            <span className="hub-cws-sr-only">Telefone: </span>
            <span>{phoneField.display}</span>
            <CopyIdentityButton field={phoneField} onCopyError={onCopyError} />
          </span>
        ) : null}
        <button
          type="button"
          className={`hub-cws-header__tutor-toggle${open ? ' hub-cws-header__tutor-toggle--open' : ''}`}
          aria-expanded={open}
          aria-controls="hub-cws-tutor-details"
          onClick={() => setOpen((prev) => !prev)}
        >
          <span>{open ? 'Ocultar dados' : 'Ver dados do tutor'}</span>
          <ChevronDown
            size={14}
            className={`hub-cws-header__tutor-chevron${open ? ' hub-cws-header__tutor-chevron--open' : ''}`}
            aria-hidden
          />
        </button>
      </div>
      {open ? (
        <div id="hub-cws-tutor-details" className="hub-cws-tutor-details">
          <dl className="hub-cws-tutor-details__grid">
            {expandedFields.map((field) => (
              <div
                key={field.key}
                className={`hub-cws-tutor-details__item${field.copyValue ? '' : ' hub-cws-tutor-details__item--empty'}`}
              >
                <dt>{field.label}</dt>
                <dd>
                  <span className="hub-cws-tutor-details__value">
                    {field.copyValue ? field.display : 'Não cadastrado'}
                  </span>
                  <CopyIdentityButton field={field} onCopyError={onCopyError} />
                </dd>
              </div>
            ))}
          </dl>
          <div className="hub-cws-tutor-details__links">
            <Link
              to={`/hub/clientes/${guardian.id}`}
              target="_blank"
              rel="noopener noreferrer"
              className="hub-cws-tutor-details__link"
            >
              Ficha do tutor
              <ExternalLink size={13} aria-hidden />
              <span className="hub-cws-sr-only"> (abre em nova aba)</span>
            </Link>
            {petId ? (
              <Link
                to={`/hub/pets/${petId}`}
                target="_blank"
                rel="noopener noreferrer"
                className="hub-cws-tutor-details__link"
              >
                Ficha do pet
                <ExternalLink size={13} aria-hidden />
                <span className="hub-cws-sr-only"> (abre em nova aba)</span>
              </Link>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
