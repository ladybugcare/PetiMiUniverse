import {
  applyArtifactOrDeliveryFailure,
  canCreateNewDocumentIdentity,
  canTransitionEventStatus,
  canTransitionLegalStatus,
  canTransitionObligationStatus,
  canTransitionTransmissionStatus,
  hasUnknownFiscalOutcome,
  requiresMutationLock,
  type FiscalLifecycleState,
} from '../contracts/states';

function makeBaseState(overrides: Partial<FiscalLifecycleState> = {}): FiscalLifecycleState {
  return {
    obligationStatus: 'draft',
    legalStatus: 'draft',
    transmissionStatus: 'not_started',
    eventStatus: 'none',
    artifacts: {
      signedXml: 'unavailable',
      authorizedXml: 'unavailable',
      auxPdf: 'unavailable',
    },
    customerDeliveryStatus: 'not_applicable',
    ...overrides,
  };
}

describe('máquina de estados multidimensional fiscal', () => {
  it('adquire proteção contra mutação atomicamente em snapshot_locking (antes de congelar snapshot e antes de signing/transmitting)', () => {
    expect(requiresMutationLock(makeBaseState({ obligationStatus: 'draft' }))).toBe(false);
    expect(requiresMutationLock(makeBaseState({ obligationStatus: 'awaiting_classification' }))).toBe(false);
    expect(requiresMutationLock(makeBaseState({ obligationStatus: 'pending_review' }))).toBe(false);

    expect(requiresMutationLock(makeBaseState({ obligationStatus: 'snapshot_locking' }))).toBe(true);
    expect(requiresMutationLock(makeBaseState({ obligationStatus: 'snapshot_frozen' }))).toBe(true);
    expect(requiresMutationLock(makeBaseState({ obligationStatus: 'issuance_in_progress' }))).toBe(true);
    expect(requiresMutationLock(makeBaseState({ obligationStatus: 'fulfilled' }))).toBe(true);
  });

  it('falha em PDF, storage de XML ou entrega ao cliente JAMAIS reverte documento autorizado para rejected nem libera nova emissão', () => {
    const authorized = makeBaseState({
      obligationStatus: 'fulfilled',
      legalStatus: 'authorized',
      transmissionStatus: 'succeeded',
      eventStatus: 'none',
      artifacts: {
        signedXml: 'available',
        authorizedXml: 'available',
        auxPdf: 'unavailable',
      },
      customerDeliveryStatus: 'pending',
    });

    const afterPdfFail = applyArtifactOrDeliveryFailure(authorized, {
      kind: 'aux_pdf_generation_failed',
    });
    expect(afterPdfFail.legalStatus).toBe('authorized');
    expect(afterPdfFail.obligationStatus).toBe('fulfilled');
    expect(afterPdfFail.transmissionStatus).toBe('succeeded');
    expect(afterPdfFail.artifacts.auxPdf).toBe('error');
    expect(canCreateNewDocumentIdentity(afterPdfFail).allowed).toBe(false);

    const afterStorageFail = applyArtifactOrDeliveryFailure(afterPdfFail, {
      kind: 'authorized_xml_storage_failed',
    });
    expect(afterStorageFail.legalStatus).toBe('authorized');
    expect(afterStorageFail.artifacts.authorizedXml).toBe('error');
    expect(canCreateNewDocumentIdentity(afterStorageFail).allowed).toBe(false);

    const afterDeliveryFail = applyArtifactOrDeliveryFailure(afterStorageFail, {
      kind: 'customer_delivery_failed',
    });
    expect(afterDeliveryFail.legalStatus).toBe('authorized');
    expect(afterDeliveryFail.customerDeliveryStatus).toBe('failed');
    expect(canCreateNewDocumentIdentity(afterDeliveryFail).allowed).toBe(false);
  });

  it('modela separadamente cancel_unknown e substitute_unknown e proíbe criação de nova identidade fiscal', () => {
    const unknownEmission = makeBaseState({
      obligationStatus: 'issuance_in_progress',
      legalStatus: 'prepared',
      transmissionStatus: 'unknown_outcome',
    });
    expect(hasUnknownFiscalOutcome(unknownEmission)).toBe(true);
    expect(canCreateNewDocumentIdentity(unknownEmission).allowed).toBe(false);

    const cancelUnknown = makeBaseState({
      obligationStatus: 'fulfilled',
      legalStatus: 'authorized',
      transmissionStatus: 'succeeded',
      eventStatus: 'cancel_unknown',
    });
    expect(hasUnknownFiscalOutcome(cancelUnknown)).toBe(true);
    expect(canCreateNewDocumentIdentity(cancelUnknown).allowed).toBe(false);
    expect(requiresMutationLock(cancelUnknown)).toBe(true);

    const substituteUnknown = makeBaseState({
      obligationStatus: 'fulfilled',
      legalStatus: 'authorized',
      transmissionStatus: 'succeeded',
      eventStatus: 'substitute_unknown',
    });
    expect(hasUnknownFiscalOutcome(substituteUnknown)).toBe(true);
    expect(canCreateNewDocumentIdentity(substituteUnknown).allowed).toBe(false);
  });

  it('só libera nova identidade após rejeição definitiva ou cancelamento/substituição concluído sem evento pendente', () => {
    const rejected = makeBaseState({
      obligationStatus: 'pending_review',
      legalStatus: 'rejected',
      transmissionStatus: 'failed_permanent',
      eventStatus: 'none',
    });
    expect(canCreateNewDocumentIdentity(rejected)).toEqual({ allowed: true });

    const cancelled = makeBaseState({
      obligationStatus: 'cancelled',
      legalStatus: 'cancelled',
      transmissionStatus: 'succeeded',
      eventStatus: 'cancel_authorized',
    });
    expect(canCreateNewDocumentIdentity(cancelled)).toEqual({ allowed: true });
  });

  it('valida transições válidas e inválidas nas 4 máquinas de transição', () => {
    expect(canTransitionObligationStatus('draft', 'snapshot_locking')).toBe(true);
    expect(canTransitionObligationStatus('snapshot_locking', 'snapshot_frozen')).toBe(true);
    expect(canTransitionObligationStatus('cancelled', 'draft')).toBe(false);

    expect(canTransitionLegalStatus('prepared', 'authorized')).toBe(true);
    expect(canTransitionLegalStatus('authorized', 'rejected')).toBe(false);

    expect(canTransitionTransmissionStatus('transmitting', 'unknown_outcome')).toBe(true);
    expect(canTransitionTransmissionStatus('succeeded', 'failed_permanent')).toBe(false);

    expect(canTransitionEventStatus('cancel_transmitting', 'cancel_unknown')).toBe(true);
    expect(canTransitionEventStatus('substitute_transmitting', 'substitute_unknown')).toBe(true);
    expect(canTransitionEventStatus('cancel_authorized', 'cancel_queued')).toBe(false);
  });
});
