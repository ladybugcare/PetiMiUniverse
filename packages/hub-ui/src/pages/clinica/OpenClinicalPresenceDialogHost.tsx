import React from 'react';
import CompleteEncounterCasePrompt from './CompleteEncounterCasePrompt.tsx';
import { OpenClinicalPresenceDialog } from './OpenClinicalPresenceDialog';
import type { useOpenClinicalPresenceFlow } from './useOpenClinicalPresenceFlow';

type Flow = ReturnType<typeof useOpenClinicalPresenceFlow>;

type Props = {
  flow: Flow;
  retryLabel?: string;
};

export const OpenClinicalPresenceDialogHost: React.FC<Props> = ({ flow, retryLabel }) => (
  <>
    <OpenClinicalPresenceDialog
      open={flow.dialogOpen}
      conflict={flow.conflict}
      busy={flow.busy}
      retryLabel={retryLabel ?? flow.retryLabel ?? 'iniciar este'}
      onDismiss={flow.dismiss}
      onContinue={flow.continueOpen}
      onCompleteAndRetry={() => void flow.completeAndRetry()}
      onCancelAndRetry={flow.cancelAndRetry}
      onGoComplete={flow.goComplete}
    />
    <CompleteEncounterCasePrompt
      open={Boolean(flow.casePrompt)}
      prompt={flow.casePrompt}
      saving={flow.casePromptSaving}
      onChoose={(choice) => void flow.handleCaseAfterComplete(choice)}
    />
  </>
);
