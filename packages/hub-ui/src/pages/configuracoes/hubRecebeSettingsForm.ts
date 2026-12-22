export const RECEBE_LINK_HOURS_MIN = 1;
export const RECEBE_LINK_HOURS_MAX = 720;

export function onlyDigits(value: string): string {
  return String(value || '').replace(/\D/g, '');
}

export function formatDocumentInput(value: string): string {
  const digits = onlyDigits(value).slice(0, 14);
  if (digits.length <= 11) {
    return digits
      .replace(/^(\d{3})(\d)/, '$1.$2')
      .replace(/^(\d{3})\.(\d{3})(\d)/, '$1.$2.$3')
      .replace(/\.(\d{3})(\d{1,2})$/, '.$1-$2');
  }
  return digits
    .replace(/^(\d{2})(\d)/, '$1.$2')
    .replace(/^(\d{2})\.(\d{3})(\d)/, '$1.$2.$3')
    .replace(/\.(\d{3})(\d)/, '.$1/$2')
    .replace(/(\d{4})(\d{1,2})$/, '$1-$2');
}

export function documentInputError(value: string): string | null {
  const digits = onlyDigits(value);
  if (!digits) return null;
  if (digits.length === 11 || digits.length === 14) return null;
  return 'Informe um CPF com 11 dígitos ou um CNPJ com 14 dígitos.';
}

export function linkHoursError(value: string): string | null {
  const raw = String(value ?? '').trim();
  if (!raw) return 'Informe a validade do link.';
  const hours = Number(raw);
  if (!Number.isInteger(hours) || hours < RECEBE_LINK_HOURS_MIN || hours > RECEBE_LINK_HOURS_MAX) {
    return `Use um número inteiro de ${RECEBE_LINK_HOURS_MIN} a ${RECEBE_LINK_HOURS_MAX} horas.`;
  }
  return null;
}

export function linkHoursHint(value: string): string {
  const hours = Number(value);
  if (!Number.isInteger(hours) || hours < 1) return 'Por quanto tempo o link enviado ao tutor fica aberto.';
  if (hours % 24 === 0) {
    const days = hours / 24;
    return `O link enviado ao tutor fica aberto por ${days} ${days === 1 ? 'dia' : 'dias'}.`;
  }
  return `O link enviado ao tutor fica aberto por ${hours} ${hours === 1 ? 'hora' : 'horas'}.`;
}

export function apiKeyInputError(value: string): string | null {
  const key = String(value || '').trim();
  if (!key) return null;
  if (!key.startsWith('inchk_') || key.length < 10) {
    return 'A API Key da InfinitePay começa com inchk_.';
  }
  return null;
}
