jest.mock('qrcode', () => ({
  toBuffer: jest.fn().mockRejectedValue(new Error('QR omitido em teste')),
}));

import { PassThrough } from 'node:stream';
import type { Response } from 'express';
import {
  buildClinicalTermSnapshot,
  computeClinicalTermContentHash,
  normalizeClinicalTermBody,
} from '../clinicalTermValidation';
import {
  buildClinicalTermVarMap,
  extractClinicalTermPlaceholders,
  formatDiagnosisLabel,
  formatWeightKgLabel,
  listMissingClinicalTermVars,
  renderClinicalTermBody,
} from '../clinicalTermTemplateVars';
import { streamValidatableClinicalTermPdf } from '../hubClinicalTermPdf';
import type { ClinicalPartySnapshot } from '../clinicalDocumentValidation';

const parties: ClinicalPartySnapshot = {
  clinic: {
    id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    name: 'Mellow Pet',
    phone: '(11) 99999-0000',
    email: 'mellowpet@outlook.com',
    address: 'Estrada Comodoro 126',
    city: 'Itapecerica da Serra',
    state: 'SP',
  },
  pet: {
    id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    name: 'Ralf',
    species: 'Canina',
    breed: 'Poodle Toy',
    birth_date: null,
  },
  guardian: {
    id: '11111111-1111-4111-8111-111111111111',
    full_name: 'Reginaldo Lima de Oliveira',
    phone: null,
    tax_id: '12345678901',
    id_doc_number: null,
    street: 'Rua Congonhas',
    street_number: '125',
    district: 'Parque São Lourenço',
    city: 'Itapecerica da Serra',
    state: 'SP',
    postal_code: null,
  },
  veterinarian: {
    id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
    full_name: 'Mirella Cassia Santos Serrao',
    crmv: '51821',
    crmv_uf: 'SP',
    signature_image_url: null,
    stamp_image_url: null,
  },
};

async function collectPdf(
  run: (res: Response) => Promise<void>,
): Promise<{ headers: Record<string, string>; pdfBuffer: Buffer }> {
  const sink = new PassThrough();
  const chunks: Buffer[] = [];
  sink.on('data', (c) => chunks.push(c as Buffer));
  const headers: Record<string, string> = {};
  const res = Object.assign(sink, {
    setHeader: (k: string, v: string) => {
      headers[k.toLowerCase()] = v;
    },
  }) as unknown as Response;

  await run(res);
  await new Promise<void>((resolve, reject) => {
    sink.on('end', resolve);
    sink.on('error', reject);
  });

  return { headers, pdfBuffer: Buffer.concat(chunks) };
}

describe('termos clínicos — snapshot e PDF', () => {
  it('normalizeClinicalTermBody trim e normaliza quebras', () => {
    expect(normalizeClinicalTermBody('  olá\r\nmundo  ')).toBe('olá\nmundo');
    expect(normalizeClinicalTermBody('   ')).toBe('');
  });

  it('renderClinicalTermBody interpola {pet}/{tutor} e remove vazios', () => {
    const out = renderClinicalTermBody(
      'Atesto que o {pet} ({especie}, {raca}), de {tutor}, veio a óbito em {cidade}.',
      {
        pet: 'Ralf',
        especie: 'Canina',
        raca: 'Poodle Toy',
        tutor: 'Reginaldo',
        cidade: 'Itapecerica da Serra',
      },
    );
    expect(out).toBe(
      'Atesto que o Ralf (Canina, Poodle Toy), de Reginaldo, veio a óbito em Itapecerica da Serra.',
    );
    expect(renderClinicalTermBody('Pet {pet} sexo {sexo}.', { pet: 'Mel' })).toBe('Pet Mel sexo .');
  });

  it('renderClinicalTermBody preserva múltiplos Enters', () => {
    const out = renderClinicalTermBody('Linha A\n\n\nLinha B', { pet: 'Mel' });
    expect(out).toBe('Linha A\n\n\nLinha B');
  });

  it('formatWeightKgLabel e formatDiagnosisLabel', () => {
    expect(formatWeightKgLabel(12.4)).toMatch(/12[,.]4 kg/);
    expect(formatWeightKgLabel('12,4')).toMatch(/12[,.]4 kg/);
    expect(formatWeightKgLabel(null)).toBe('');
    expect(formatDiagnosisLabel({ conclusion: 'Gastroenterite', suspicions: 'GI' })).toBe(
      'Gastroenterite',
    );
    expect(formatDiagnosisLabel({ suspicions: 'Suspeita GI' })).toBe('Suspeita GI');
    expect(formatDiagnosisLabel(null)).toBe('');
  });

  it('buildClinicalTermVarMap preenche microchip, peso, cirurgia, preventivo, internação e óbito', () => {
    const vars = buildClinicalTermVarMap({
      parties,
      issuedAt: '2026-12-01T12:00:00.000Z',
      petExtras: {
        sex: 'M',
        coat_color: 'Branca',
        external_microchip: '985112004567890',
        neutered: true,
        size_tier: 'medio',
      },
      termContext: {
        weight_kg: 12.4,
        queixa: 'Vômito',
        diagnostico: 'Gastroenterite',
        procedimento: 'OH',
        anesthetic_risk: 'II',
        surgery_at: '2026-11-28T10:00:00.000-03:00',
        vacina: 'V10',
        vermifugo: 'Drontal',
        lote: 'L001',
        proxima_dose: '2027-03-15',
        motivo_internacao: 'Pós-op',
        admitted_at: '2026-11-28T18:00:00.000-03:00',
        discharged_at: '2026-11-30T10:00:00.000-03:00',
        death_type: 'euthanasia',
        death_cause: 'Insuficiência renal',
        pet_deceased_at: '2026-11-30T15:45:00.000-03:00',
      },
    });

    expect(vars.microchip).toBe('985112004567890');
    expect(vars.castrado).toBe('Sim');
    expect(vars.porte).toBe('Médio');
    expect(vars.peso).toMatch(/12[,.]4 kg/);
    expect(vars.telefone_clinica).toBe('(11) 99999-0000');
    expect(vars.endereco_clinica).toBe('Estrada Comodoro 126');
    expect(
      buildClinicalTermVarMap({
        parties: {
          ...parties,
          guardian: { ...parties.guardian, postal_code: '06850450' },
        },
        issuedAt: '2026-12-01T12:00:00.000Z',
      }).cep,
    ).toBe('06850-450');
    expect(vars.queixa).toBe('Vômito');
    expect(vars.diagnostico).toBe('Gastroenterite');
    expect(vars.procedimento).toBe('OH');
    expect(vars.risco_asa).toBe('ASA II');
    expect(vars.data_cirurgia).toBe('28/11/2026');
    expect(vars.vacina).toBe('V10');
    expect(vars.vermifugo).toBe('Drontal');
    expect(vars.lote).toBe('L001');
    expect(vars.proxima_dose).toBe('15/03/2027');
    expect(vars.motivo_internacao).toBe('Pós-op');
    expect(vars.data_internacao).toBe('28/11/2026');
    expect(vars.data_alta).toBe('30/11/2026');
    expect(vars.tipo_obito).toBe('Eutanásia');
    expect(vars.causa_obito).toBe('Insuficiência renal');
    expect(vars.data_obito).toBe('30/11/2026');
  });

  it('placeholders de contexto vazio somem do texto', () => {
    const out = renderClinicalTermBody(
      'Pet {pet} peso {peso} procedimento {procedimento} microchip {microchip}.',
      { pet: 'Mel' },
    );
    expect(out).toBe('Pet Mel peso procedimento microchip .');
  });

  it('listMissingClinicalTermVars só aponta chaves usadas e vazias', () => {
    const body =
      'Pet {pet_nome} peso {peso}, microchip {microchip}, procedimento {procedimento}.';
    expect(extractClinicalTermPlaceholders(body)).toEqual([
      'pet',
      'microchip',
      'peso',
      'procedimento',
    ]);
    expect(
      listMissingClinicalTermVars(body, {
        pet: 'Mel',
        peso: '12 kg',
        microchip: '',
        procedimento: undefined,
      }),
    ).toEqual(['microchip', 'procedimento']);
  });

  it('buildClinicalTermSnapshot resolve variáveis e guarda o template', () => {
    const snapshot = buildClinicalTermSnapshot({
      templateId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      title: 'Atestado de óbito',
      category: 'eutanasia',
      bodyTemplate:
        'Atesto que o animal {pet}, espécie {especie}, responsável {tutor}, veio a óbito em {data_obito} às {hora_obito} ({tipo_obito}). Microchip {microchip}. Emitido em {data}.',
      documentVersion: 1,
      hubEncounterId: null,
      petId: parties.pet.id,
      issuedAt: '2026-12-01T12:00:00.000Z',
      deceasedAt: '2026-11-30T15:45:00.000-03:00',
      parties,
      petExtras: {
        sex: 'M',
        coat_color: 'Branca',
        external_microchip: '985112004567890',
        neutered: false,
        size_tier: 'pequeno',
      },
      termContext: {
        death_type: 'euthanasia',
        death_cause: 'IR',
      },
    });

    expect(snapshot.issued_place).toBe('Itapecerica da Serra/SP');
    expect(snapshot.body_template).toContain('{pet}');
    expect(snapshot.body_text).toContain('Ralf');
    expect(snapshot.body_text).toContain('Canina');
    expect(snapshot.body_text).toContain('Reginaldo Lima de Oliveira');
    expect(snapshot.body_text).toContain('30/11/2026');
    expect(snapshot.body_text).toMatch(/15:45|18:45/);
    expect(snapshot.body_text).toContain('Eutanásia');
    expect(snapshot.body_text).toContain('985112004567890');
    expect(snapshot.body_text).not.toContain('{pet}');
    expect(snapshot.body_text).not.toContain('{data_obito}');
    expect(snapshot.body_text).not.toContain('{tipo_obito}');
    expect(snapshot.veterinarian.crmv).toBe('51821');

    const h1 = computeClinicalTermContentHash(snapshot);
    const h2 = computeClinicalTermContentHash({ ...snapshot });
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[a-f0-9]{64}$/);
  });

  it('streamValidatableClinicalTermPdf gera PDF application/pdf', async () => {
    const snapshot = buildClinicalTermSnapshot({
      templateId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      title: 'Atestado de óbito',
      category: 'outro',
      bodyTemplate:
        'Atesto para os devidos fins que o {pet} veio a óbito na localidade informada.',
      documentVersion: 2,
      hubEncounterId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      petId: parties.pet.id,
      issuedAt: '2026-12-01T12:00:00.000Z',
      parties,
    });

    const { headers, pdfBuffer } = await collectPdf((res) =>
      streamValidatableClinicalTermPdf(res, snapshot),
    );

    expect(headers['content-type']).toBe('application/pdf');
    expect(headers['content-disposition']).toMatch(/inline; filename="termo-/);
    expect(pdfBuffer.slice(0, 5).toString('utf8')).toBe('%PDF-');
    expect(pdfBuffer.length).toBeGreaterThan(500);
  });

  it('streamValidatableClinicalTermPdf gera PDF com logo da clínica', async () => {
    const png1x1 = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAPyklBQ==',
      'base64',
    );
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      arrayBuffer: async () => png1x1,
    } as unknown as globalThis.Response);

    const snapshot = buildClinicalTermSnapshot({
      templateId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      title: 'Atestado de óbito',
      category: 'outro',
      bodyTemplate: 'Atesto para os devidos fins que o {pet} veio a óbito na localidade informada.',
      documentVersion: 2,
      hubEncounterId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      petId: parties.pet.id,
      issuedAt: '2026-12-01T12:00:00.000Z',
      parties: {
        ...parties,
        clinic: { ...parties.clinic, photo_url: 'https://cdn.example/clinics/logo.png' },
      },
    });

    try {
      const { pdfBuffer } = await collectPdf((res) => streamValidatableClinicalTermPdf(res, snapshot));
      expect(pdfBuffer.slice(0, 5).toString('utf8')).toBe('%PDF-');
      expect(pdfBuffer.length).toBeGreaterThan(500);
      expect(fetchSpy).toHaveBeenCalledWith('https://cdn.example/clinics/logo.png');
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
