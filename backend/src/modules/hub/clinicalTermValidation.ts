import {
  computeSnapshotHash,
  type ClinicalPartySnapshot,
} from './clinicalDocumentValidation';
import {
  buildClinicalTermVarMap,
  renderClinicalTermBody,
  type ClinicalTermContext,
  type ClinicalTermPetExtras,
} from './clinicalTermTemplateVars';

export const CLINICAL_TERM_BODY_MAX = 20_000;

export type ClinicalTermSnapshot = ClinicalPartySnapshot & {
  version: 1;
  template_id: string;
  title: string;
  category: string;
  /** Texto já interpolado (vai para o PDF). */
  body_text: string;
  /** Modelo original com `{variáveis}` (auditoria). */
  body_template?: string;
  document_version: number;
  hub_encounter_id: string | null;
  pet_id: string;
  issued_at: string;
  issued_place: string | null;
};

export function buildClinicalTermSnapshot(input: {
  templateId: string;
  title: string;
  category: string;
  /** Corpo do modelo (pode conter `{pet}`, `{tutor}`, …). */
  bodyTemplate: string;
  documentVersion: number;
  hubEncounterId: string | null;
  petId: string;
  issuedAt: string;
  /** Data/hora do óbito quando a emissão vem do registro de óbito. */
  deceasedAt?: string | null;
  parties: ClinicalPartySnapshot;
  petExtras?: ClinicalTermPetExtras | null;
  termContext?: ClinicalTermContext | null;
}): ClinicalTermSnapshot {
  const city = input.parties.clinic.city?.trim() || null;
  const state = input.parties.clinic.state?.trim() || null;
  const issued_place =
    city && state ? `${city}/${state}` : city || state || null;

  const vars = buildClinicalTermVarMap({
    parties: input.parties,
    issuedAt: input.issuedAt,
    deceasedAt: input.deceasedAt ?? null,
    petExtras: input.petExtras,
    termContext: input.termContext,
  });
  const body_text = renderClinicalTermBody(input.bodyTemplate, vars);

  return {
    version: 1,
    template_id: input.templateId,
    title: input.title,
    category: input.category,
    body_text,
    body_template: input.bodyTemplate,
    document_version: input.documentVersion,
    hub_encounter_id: input.hubEncounterId,
    pet_id: input.petId,
    issued_at: input.issuedAt,
    issued_place,
    clinic: input.parties.clinic,
    pet: input.parties.pet,
    guardian: input.parties.guardian,
    veterinarian: input.parties.veterinarian,
  };
}

export function computeClinicalTermContentHash(snapshot: ClinicalTermSnapshot): string {
  return computeSnapshotHash(snapshot);
}

export function normalizeClinicalTermBody(raw: string): string {
  return raw.replace(/\r\n/g, '\n').trim();
}
