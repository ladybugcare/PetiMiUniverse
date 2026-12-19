import { describe, expect, it } from 'vitest';
import { resolveGuardianTaxId } from '../hubGuardianTaxIdPolicy';

const VALID_CPF = '26290449800';
const VALID_CNPJ = '11222333000181';

describe('resolveGuardianTaxId', () => {
  it('PF com CPF obrigatório recusa vazio', () => {
    const r = resolveGuardianTaxId({
      clientKind: 'individual',
      taxIdRaw: '',
      guardianCpfRequired: true,
    });
    expect(r).toEqual({ ok: false, message: 'CPF é obrigatório' });
  });

  it('PF com CPF opcional aceita vazio', () => {
    const r = resolveGuardianTaxId({
      clientKind: 'individual',
      taxIdRaw: null,
      guardianCpfRequired: false,
    });
    expect(r).toEqual({ ok: true, taxId: null });
  });

  it('PF com CPF opcional ainda recusa CPF inválido', () => {
    const r = resolveGuardianTaxId({
      clientKind: 'individual',
      taxIdRaw: '111.111.111-11',
      guardianCpfRequired: false,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toBe('CPF inválido');
  });

  it('PF aceita CPF válido com máscara', () => {
    const r = resolveGuardianTaxId({
      clientKind: 'individual',
      taxIdRaw: '262.904.498-00',
      guardianCpfRequired: false,
    });
    expect(r).toEqual({ ok: true, taxId: VALID_CPF });
  });

  it('PJ exige CNPJ mesmo com CPF opcional', () => {
    const empty = resolveGuardianTaxId({
      clientKind: 'company',
      taxIdRaw: '',
      guardianCpfRequired: false,
    });
    expect(empty).toEqual({ ok: false, message: 'CNPJ é obrigatório' });

    const cpfNoLugar = resolveGuardianTaxId({
      clientKind: 'company',
      taxIdRaw: VALID_CPF,
      guardianCpfRequired: false,
    });
    expect(cpfNoLugar.ok).toBe(false);
  });

  it('PJ aceita CNPJ válido', () => {
    const r = resolveGuardianTaxId({
      clientKind: 'company',
      taxIdRaw: VALID_CNPJ,
      guardianCpfRequired: true,
    });
    expect(r).toEqual({ ok: true, taxId: VALID_CNPJ });
  });

  it('limpar CPF no modo opcional grava nulo', () => {
    const r = resolveGuardianTaxId({
      clientKind: 'individual',
      taxIdRaw: '   ',
      guardianCpfRequired: false,
    });
    expect(r).toEqual({ ok: true, taxId: null });
  });
});
