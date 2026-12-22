/** Tela de um atendimento clínico: /hub/clinica/atendimentos/:encounterId */
export function isClinicalEncounterPage(pathname: string): boolean {
  return /^\/hub\/clinica\/atendimentos\/[^/]+\/?$/.test(pathname);
}
