/** Flags do PetMi Connect. Clínico e UI nascem desligados. */
export function isPetmiMcpClinicalEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return String(env.PETMI_MCP_CLINICAL_ENABLED ?? '').toLowerCase() === 'true';
}

export function isPetmiClinicalRevisionEnforce(env: NodeJS.ProcessEnv = process.env): boolean {
  return String(env.PETMI_CLINICAL_REVISION_ENFORCE ?? 'true').toLowerCase() !== 'false';
}

export function isPetmiMcpUiEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return String(env.PETMI_MCP_UI_ENABLED ?? '').toLowerCase() === 'true';
}

/** RBAC da Alexa é obrigatório, salvo desligamento explícito de emergência. */
export function isAlexaRbacEnforced(env: NodeJS.ProcessEnv = process.env): boolean {
  return String(env.PETMI_ALEXA_ENFORCE_RBAC ?? 'true').toLowerCase() !== 'false';
}
