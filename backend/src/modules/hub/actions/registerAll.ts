import {
  registerGroomingActions,
  resetGroomingActionsRegistrationForTests,
} from './grooming/registerGroomingActions';
import {
  registerClinicalActions,
  resetClinicalActionsRegistrationForTests,
} from './clinical/registerClinicalActions';
import {
  registerIdentityActions,
  resetIdentityActionsRegistrationForTests,
} from './identity/registerIdentityActions';
import { clearActionRegistryForTests } from './registry';

let ready = false;

/** Registra o catálogo da POC (idempotente). */
export function ensureActionsRegistered(): void {
  if (ready) return;
  registerIdentityActions();
  registerGroomingActions();
  registerClinicalActions();
  ready = true;
}

export function resetActionsRegistrationForTests(): void {
  ready = false;
  resetIdentityActionsRegistrationForTests();
  resetGroomingActionsRegistrationForTests();
  resetClinicalActionsRegistrationForTests();
  clearActionRegistryForTests();
}
