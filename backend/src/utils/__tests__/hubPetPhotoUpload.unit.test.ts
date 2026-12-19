import { describe, expect, it, vi } from 'vitest';

vi.mock('../../config/supabase', () => ({
  supabaseAdmin: {
    storage: {
      createBucket: vi.fn(),
      from: vi.fn(),
    },
  },
}));

import {
  HUB_PET_PHOTO_MAX_BYTES,
  HUB_PET_PHOTO_MIME_TYPES,
  validateHubPetPhotoFile,
} from '../hubPetPhotoUpload.js';

/** JPEG mínimo válido (magic FF D8 FF + padding). */
function jpegBuffer(size = 64): Buffer {
  const buf = Buffer.alloc(size, 0);
  buf[0] = 0xff;
  buf[1] = 0xd8;
  buf[2] = 0xff;
  return buf;
}

describe('validateHubPetPhotoFile', () => {
  it('aceita JPEG dentro do limite', () => {
    expect(() =>
      validateHubPetPhotoFile({
        buffer: jpegBuffer(128),
        originalname: 'nina.jpg',
        mimetype: 'image/jpeg',
      }),
    ).not.toThrow();
  });

  it('rejeita PDF', () => {
    const pdf = Buffer.from('%PDF-1.4 fake');
    expect(() =>
      validateHubPetPhotoFile({
        buffer: pdf,
        originalname: 'laudo.pdf',
        mimetype: 'application/pdf',
      }),
    ).toThrow(/não permitido/i);
  });

  it('rejeita arquivo acima do limite de 5 MB', () => {
    expect(() =>
      validateHubPetPhotoFile({
        buffer: jpegBuffer(HUB_PET_PHOTO_MAX_BYTES + 1),
        originalname: 'grande.jpg',
        mimetype: 'image/jpeg',
      }),
    ).toThrow(/excede o limite/i);
  });

  it('expõe MIME permitidos alinhados ao bucket', () => {
    expect([...HUB_PET_PHOTO_MIME_TYPES]).toEqual([
      'image/jpeg',
      'image/jpg',
      'image/png',
      'image/webp',
    ]);
    expect(HUB_PET_PHOTO_MAX_BYTES).toBe(5 * 1024 * 1024);
  });
});
