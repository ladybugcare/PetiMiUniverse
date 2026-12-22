import { describe, expect, it } from 'vitest';
import {
  apiKeyInputError,
  documentInputError,
  formatDocumentInput,
  linkHoursError,
  linkHoursHint,
} from './hubRecebeSettingsForm';

describe('hubRecebeSettingsForm', () => {
  it('formata CPF e CNPJ enquanto o usuário digita', () => {
    expect(formatDocumentInput('12345678901')).toBe('123.456.789-01');
    expect(formatDocumentInput('12345678000190')).toBe('12.345.678/0001-90');
    expect(formatDocumentInput('12.345.678/0001-90123')).toBe('12.345.678/0001-90');
  });

  it('aceita documento vazio, CPF ou CNPJ completo', () => {
    expect(documentInputError('')).toBeNull();
    expect(documentInputError('123.456.789-01')).toBeNull();
    expect(documentInputError('12.345.678/0001-90')).toBeNull();
    expect(documentInputError('12345')).toMatch(/CPF/);
  });

  it('valida a validade do link e descreve o prazo', () => {
    expect(linkHoursError('72')).toBeNull();
    expect(linkHoursError('')).toBe('Informe a validade do link.');
    expect(linkHoursError('0')).toMatch(/1 a 720/);
    expect(linkHoursError('721')).toMatch(/1 a 720/);
    expect(linkHoursHint('72')).toBe('O link enviado ao tutor fica aberto por 3 dias.');
    expect(linkHoursHint('5')).toBe('O link enviado ao tutor fica aberto por 5 horas.');
  });

  it('avisa quando a API Key nova não tem o formato da InfinitePay', () => {
    expect(apiKeyInputError('')).toBeNull();
    expect(apiKeyInputError('inchk_abcdef')).toBeNull();
    expect(apiKeyInputError('chave-errada')).toMatch(/inchk_/);
  });
});
