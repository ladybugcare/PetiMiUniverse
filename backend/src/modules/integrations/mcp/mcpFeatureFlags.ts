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

/**
 * Fallback: exige aprovação autenticada no Hub antes do confirm_save clínico.
 * Default desligado — a confirmação do rascunho em andamento acontece no ChatGPT.
 */
export function isPetmiMcpClinicalHubApprovalRequired(env: NodeJS.ProcessEnv = process.env): boolean {
  return String(env.PETMI_MCP_CLINICAL_HUB_APPROVAL ?? '').toLowerCase() === 'true';
}

/**
 * Fallback: exige aprovação autenticada no Hub antes de marcar banho/tosa como pronto.
 * Default desligado — a confirmação acontece na conversa do ChatGPT.
 */
export function isPetmiMcpGroomingHubApprovalRequired(env: NodeJS.ProcessEnv = process.env): boolean {
  return String(env.PETMI_MCP_GROOMING_HUB_APPROVAL ?? '').toLowerCase() === 'true';
}

/** RBAC da Alexa é obrigatório, salvo desligamento explícito de emergência. */
export function isAlexaRbacEnforced(env: NodeJS.ProcessEnv = process.env): boolean {
  return String(env.PETMI_ALEXA_ENFORCE_RBAC ?? 'true').toLowerCase() !== 'false';
}
