/** Campos mínimos para liberar/emitir NFS-e em homologação (não inventa dados). */
export function assertEmitterReadyForHomologation(emitter: {
  cnpj?: string | null;
  legal_name?: string | null;
  im?: string | null;
  address_cmun?: string | null;
}): void {
  const missing: string[] = [];
  const cnpjDigits = String(emitter.cnpj ?? '').replace(/\D+/g, '');
  const cmunDigits = String(emitter.address_cmun ?? '').replace(/\D+/g, '');
  if (cnpjDigits.length !== 14) missing.push('CNPJ');
  if (!String(emitter.legal_name ?? '').trim()) missing.push('razão social');
  if (!String(emitter.im ?? '').trim()) missing.push('inscrição municipal (IM)');
  if (cmunDigits.length !== 7) missing.push('código IBGE do município (cMun)');
  if (missing.length > 0) {
    throw new Error(
      `Não é possível liberar para homologação: complete ${missing.join(', ')} no cadastro do emitente.`,
    );
  }
}
