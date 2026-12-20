import { canonicalPayloadHash } from '../confirmationStore';

describe('hash da confirmação', () => {
  it('confere depois que o payload passa pela serialização JSON do banco', () => {
    const payload = {
      pet_name: 'Bidu',
      prescription_id: null,
      items: [
        {
          medication_name: 'Dipirona',
          concentration: '500 mg/ml',
          presentation: undefined,
          quantity: undefined,
          posology: 'a cada 8 horas',
          instructions: undefined,
        },
      ],
      exams: [{ exam_type: 'Hemograma', lab_name: undefined, notes: undefined }],
      referral: { specialty: 'Cardiologia', specialist_name: undefined, notes: undefined },
      list: [undefined, 'a'],
    };
    const stored = JSON.parse(JSON.stringify(payload));
    expect(canonicalPayloadHash(stored)).toBe(canonicalPayloadHash(payload));
  });

  it('continua distinguindo conteúdos diferentes', () => {
    expect(canonicalPayloadHash({ medication_name: 'Dipirona' })).not.toBe(
      canonicalPayloadHash({ medication_name: 'Amoxicilina' }),
    );
  });

  it('não depende da ordem das chaves', () => {
    expect(canonicalPayloadHash({ a: 1, b: { d: 2, c: 3 } })).toBe(
      canonicalPayloadHash({ b: { c: 3, d: 2 }, a: 1 }),
    );
  });
});
