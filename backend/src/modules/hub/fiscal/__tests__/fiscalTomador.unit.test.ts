import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FiscalBlockedError } from '../fiscalBlock';
import {
  resolveFiscalTomador,
  tomadorToDps,
  type FiscalGuardianRecord,
  type FiscalTomadorLookup,
} from '../fiscalTomador';

const CLINIC = 'clinic-a';

function lookupWith(rows: Array<FiscalGuardianRecord & { clinic_id: string }>): FiscalTomadorLookup {
  return {
    async guardianById(clinicId, id) {
      return rows.find((r) => r.clinic_id === clinicId && r.id === id) ?? null;
    },
    async guardiansByTaxId(clinicId, variants) {
      return rows.filter((r) => r.clinic_id === clinicId && variants.includes(String(r.tax_id)));
    },
  };
}

const pf = {
  clinic_id: CLINIC,
  id: 'g-pf',
  client_kind: 'individual',
  full_name: 'Maria Tutora',
  legal_name: null,
  tax_id: '111.444.777-35',
};
const pj = {
  clinic_id: CLINIC,
  id: 'g-pj',
  client_kind: 'company',
  full_name: 'Contato',
  legal_name: 'Canil Alfa LTDA',
  tax_id: '12ABC34501DE35',
};
const outraClinica = { ...pf, clinic_id: 'clinic-b', id: 'g-b' };

async function blocked(p: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(p, (e: unknown) => e instanceof FiscalBlockedError && e.code === code);
}

describe('tomador PF/PJ', () => {
  it('PF do cadastro vira toma/CPF com nome do tutor', async () => {
    const t = await resolveFiscalTomador(CLINIC, { hub_guardian_id: 'g-pf' }, lookupWith([pf, pj]));
    assert.deepEqual(tomadorToDps(t), { CPF: '11144477735', xNome: 'Maria Tutora' });
    assert.equal(t.hubGuardianId, 'g-pf');
  });

  it('PJ do cadastro vira toma/CNPJ (alfanumérico) com razão social', async () => {
    const t = await resolveFiscalTomador(CLINIC, { hub_guardian_id: 'g-pj' }, lookupWith([pf, pj]));
    assert.deepEqual(tomadorToDps(t), { CNPJ: '12ABC34501DE35', xNome: 'Canil Alfa LTDA' });
  });

  it('documento digitado reutiliza o cadastro existente (inclusive gravado com máscara)', async () => {
    const t = await resolveFiscalTomador(
      CLINIC,
      { tax_id: '11144477735', name: 'Outro Nome' },
      lookupWith([pf]),
    );
    assert.equal(t.source, 'guardian_by_tax_id');
    assert.equal(t.hubGuardianId, 'g-pf');
    assert.equal(t.name, 'Maria Tutora');
  });

  it('documento sem cadastro exige nome e é aceito como informado', async () => {
    const t = await resolveFiscalTomador(
      CLINIC,
      { tax_id: '11.222.333/0001-81', name: 'Empresa Nova SA' },
      lookupWith([]),
    );
    assert.deepEqual(tomadorToDps(t), { CNPJ: '11222333000181', xNome: 'Empresa Nova SA' });
    await blocked(
      resolveFiscalTomador(CLINIC, { tax_id: '11222333000181' }, lookupWith([])),
      'FISCAL_TOMADOR_NAME_MISSING',
    );
  });

  it('cliente de outra clínica não é encontrado', async () => {
    await blocked(
      resolveFiscalTomador(CLINIC, { hub_guardian_id: 'g-b' }, lookupWith([outraClinica])),
      'FISCAL_TOMADOR_NOT_FOUND',
    );
  });

  it('PF cadastrada com CNPJ, CPF com DV errado ou sem documento bloqueiam com orientação', async () => {
    await blocked(
      resolveFiscalTomador(
        CLINIC,
        { hub_guardian_id: 'g-x' },
        lookupWith([{ ...pf, id: 'g-x', tax_id: '11222333000181' }]),
      ),
      'FISCAL_TOMADOR_DOCUMENT_INVALID',
    );
    await blocked(
      resolveFiscalTomador(CLINIC, { tax_id: '11144477736', name: 'X' }, lookupWith([])),
      'FISCAL_TOMADOR_DOCUMENT_INVALID',
    );
    await blocked(
      resolveFiscalTomador(
        CLINIC,
        { hub_guardian_id: 'g-y' },
        lookupWith([{ ...pf, id: 'g-y', tax_id: null }]),
      ),
      'FISCAL_TOMADOR_DOCUMENT_INVALID',
    );
  });

  it('documento duplicado no cadastro exige seleção explícita', async () => {
    await blocked(
      resolveFiscalTomador(
        CLINIC,
        { tax_id: '11144477735', name: 'X' },
        lookupWith([pf, { ...pf, id: 'g-dup', tax_id: '11144477735' }]),
      ),
      'FISCAL_TOMADOR_AMBIGUOUS',
    );
  });
});
