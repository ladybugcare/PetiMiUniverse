import { describe, expect, it } from 'vitest';
import {
  formatVetStampCrmvLine,
  missingVetStampFieldsMessage,
  resolveVetStampIdentity,
  wrapStampLines,
} from './hubVetStampLayout';

describe('resolveVetStampIdentity', () => {
  it('usa nome completo, CRMV e UF', () => {
    expect(
      resolveVetStampIdentity({
        fullName: '  Dra. Ana Silva  ',
        displayName: 'Ana',
        crmv: ' 12345 ',
        crmvUf: 'sp',
      }),
    ).toEqual({
      identity: { fullName: 'Dra. Ana Silva', crmv: '12345', crmvUf: 'SP' },
      missing: [],
    });
  });

  it('cai no nome de exibição quando o nome completo está vazio', () => {
    expect(
      resolveVetStampIdentity({
        fullName: '  ',
        displayName: 'Dr. Pedro',
        crmv: '999',
        crmvUf: 'RJ',
      }).identity,
    ).toEqual({ fullName: 'Dr. Pedro', crmv: '999', crmvUf: 'RJ' });
  });

  it('lista campos faltando', () => {
    expect(resolveVetStampIdentity({ fullName: 'Ana', crmv: '', crmvUf: 'S' }).missing).toEqual([
      'crmv',
      'crmvUf',
    ]);
  });
});

describe('formatVetStampCrmvLine', () => {
  it('monta a linha do CRMV', () => {
    expect(formatVetStampCrmvLine('12345', 'sp')).toBe('CRMV 12345 / SP');
  });
});

describe('wrapStampLines', () => {
  const measure = (value: string) => value.length * 10;

  it('quebra o nome em linhas que cabem na largura', () => {
    expect(wrapStampLines('Dra. Ana Maria Silva', 90, measure)).toEqual(['Dra. Ana', 'Maria', 'Silva']);
  });

  it('mantém uma linha quando o texto cabe', () => {
    expect(wrapStampLines('Dr. João', 200, measure)).toEqual(['Dr. João']);
  });
});

describe('missingVetStampFieldsMessage', () => {
  it('no perfil pede para completar CRMV na Equipe', () => {
    expect(missingVetStampFieldsMessage(['crmv', 'crmvUf'], 'profile')).toBe(
      'Para criar o carimbo, peça à clínica para completar CRMV e UF na Equipe.',
    );
  });

  it('na Equipe pede para preencher o cadastro', () => {
    expect(missingVetStampFieldsMessage(['crmv'], 'equipe')).toBe(
      'Preencha CRMV no cadastro para criar o carimbo.',
    );
  });
});
