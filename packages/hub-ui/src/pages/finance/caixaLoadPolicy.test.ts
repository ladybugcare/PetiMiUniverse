import { describe, expect, it } from 'vitest';
import {
  caixaClosedScreenReady,
  caixaLoadWaitsForDayBoard,
  caixaShouldRefetchDayBoardAfterFullLoad,
} from './caixaLoadPolicy';

describe('caixaLoadWaitsForDayBoard', () => {
  it('não espera o day-board quando o caixa está fechado', () => {
    expect(caixaLoadWaitsForDayBoard(null)).toBe(false);
    expect(caixaLoadWaitsForDayBoard(undefined)).toBe(false);
    expect(caixaLoadWaitsForDayBoard('')).toBe(false);
  });

  it('espera o day-board quando há turno aberto', () => {
    expect(caixaLoadWaitsForDayBoard('sess-1')).toBe(true);
  });
});

describe('caixaClosedScreenReady', () => {
  it('libera a tela fechada assim que a sessão foi verificada', () => {
    expect(caixaClosedScreenReady({ cashChecked: true, cashOpen: false })).toBe(true);
  });

  it('não libera enquanto a sessão ainda não voltou', () => {
    expect(caixaClosedScreenReady({ cashChecked: false, cashOpen: false })).toBe(false);
  });

  it('não trata turno aberto como tela fechada', () => {
    expect(caixaClosedScreenReady({ cashChecked: true, cashOpen: true })).toBe(false);
  });
});

describe('caixaShouldRefetchDayBoardAfterFullLoad', () => {
  it('não pede um segundo day-board depois do load completo', () => {
    expect(caixaShouldRefetchDayBoardAfterFullLoad()).toBe(false);
  });
});
