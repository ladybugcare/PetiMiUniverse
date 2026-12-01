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
import { renderClinicalTermBody } from '../clinicalTermTemplateVars';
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

  it('buildClinicalTermSnapshot resolve variáveis e guarda o template', () => {
    const snapshot = buildClinicalTermSnapshot({
      templateId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      title: 'Atestado de óbito',
      category: 'eutanasia',
      bodyTemplate:
        'Atesto que o animal {pet}, espécie {especie}, responsável {tutor}, veio a óbito em {data_obito} às {hora_obito}. Emitido em {data}.',
      documentVersion: 1,
      hubEncounterId: null,
      petId: parties.pet.id,
      issuedAt: '2026-12-01T12:00:00.000Z',
      deceasedAt: '2026-11-30T15:45:00.000-03:00',
      parties,
      petExtras: { sex: 'M', coat_color: 'Branca' },
    });

    expect(snapshot.issued_place).toBe('Itapecerica da Serra/SP');
    expect(snapshot.body_template).toContain('{pet}');
    expect(snapshot.body_text).toContain('Ralf');
    expect(snapshot.body_text).toContain('Canina');
    expect(snapshot.body_text).toContain('Reginaldo Lima de Oliveira');
    expect(snapshot.body_text).toContain('30/11/2026');
    expect(snapshot.body_text).toMatch(/15:45|18:45/);
    expect(snapshot.body_text).not.toContain('{pet}');
    expect(snapshot.body_text).not.toContain('{data_obito}');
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
});
