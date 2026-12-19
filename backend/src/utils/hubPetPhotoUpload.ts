import { supabaseAdmin } from '../config/supabase';
import { validateFile, sanitizeFilename } from './fileValidation.js';
import { logger } from './logger.js';

export const HUB_PET_PHOTOS_BUCKET = 'hub-pet-photos';
export const HUB_PET_PHOTO_MAX_BYTES = 5 * 1024 * 1024;
export const HUB_PET_PHOTO_MIME_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'] as const;

export type HubPetPhotoFile = {
  buffer: Buffer;
  originalname: string;
  mimetype: string;
};

function isBucketNotFound(err: { message?: string } | null | undefined): boolean {
  const m = (err?.message ?? '').toLowerCase();
  return m.includes('bucket not found') || (m.includes('not found') && m.includes('bucket'));
}

function isBucketAlreadyExists(err: { message?: string } | null | undefined): boolean {
  const m = (err?.message ?? '').toLowerCase();
  return (
    m.includes('already exists') ||
    m.includes('resource already exists') ||
    m.includes('duplicate') ||
    m.includes('name is already taken')
  );
}

/**
 * Garante o bucket de fotos do pet (ex.: ambientes onde a migration SQL ainda não correu).
 * Para políticas RLS finas em `storage.objects`, use `217_create_hub_pet_photos_bucket.sql`.
 */
async function ensureHubPetPhotosBucket(): Promise<void> {
  const { error } = await supabaseAdmin.storage.createBucket(HUB_PET_PHOTOS_BUCKET, {
    public: true,
    fileSizeLimit: HUB_PET_PHOTO_MAX_BYTES,
    allowedMimeTypes: [...HUB_PET_PHOTO_MIME_TYPES],
  });
  if (!error) {
    logger.info('[hub_pet_photo] bucket created', { bucket: HUB_PET_PHOTOS_BUCKET });
    return;
  }
  if (isBucketAlreadyExists(error)) {
    return;
  }
  logger.error('[hub_pet_photo] createBucket failed', { message: error.message });
  throw new Error(
    `Não foi possível preparar o armazenamento de fotos do pet (${error.message}). ` +
      'No Supabase (SQL Editor), execute `petimi_hub/217_create_hub_pet_photos_bucket.sql` ou crie manualmente o bucket «hub-pet-photos» (público, até 5 MB, JPEG/PNG/WEBP).'
  );
}

/** Valida MIME, tamanho e magic number — contrato do upload de foto do pet. */
export function validateHubPetPhotoFile(file: HubPetPhotoFile): void {
  validateFile(file.buffer, file.mimetype, file.originalname, {
    allowedTypes: [...HUB_PET_PHOTO_MIME_TYPES],
    maxSize: HUB_PET_PHOTO_MAX_BYTES,
    requireSignature: true,
  });
}

/**
 * Envia foto de perfil do pet para Storage (bucket `hub-pet-photos`).
 * Caminho: `{clinicId}/pet-{petId}/photo-{timestamp}-{rand}.{ext}` — upload apenas pelo backend (service role).
 */
export async function uploadHubPetPhotoToStorage(
  file: HubPetPhotoFile,
  clinicId: string,
  petId: string,
): Promise<{ url: string; path: string }> {
  validateHubPetPhotoFile(file);

  const sanitized = sanitizeFilename(file.originalname);
  const extRaw = sanitized.split('.').pop()?.toLowerCase() || 'jpg';
  const safeExt = ['jpg', 'jpeg', 'png', 'webp'].includes(extRaw) ? extRaw : 'jpg';
  const fileName = `${clinicId}/pet-${petId}/photo-${Date.now()}-${Math.random().toString(36).slice(2, 9)}.${safeExt}`;

  const doUpload = () =>
    supabaseAdmin.storage.from(HUB_PET_PHOTOS_BUCKET).upload(fileName, file.buffer, {
      contentType: file.mimetype,
      upsert: false,
    });

  let { error } = await doUpload();

  if (error && isBucketNotFound(error)) {
    logger.warn('[hub_pet_photo] bucket missing, creating', { message: error.message });
    await ensureHubPetPhotosBucket();
    ({ error } = await doUpload());
  }

  if (error) {
    logger.error('[hub_pet_photo] upload failed', { clinicId, petId, fileName, message: error.message });
    if (isBucketNotFound(error)) {
      throw new Error(
        'Bucket «hub-pet-photos» não disponível. No Supabase, execute `petimi_hub/217_create_hub_pet_photos_bucket.sql` e confirme a service role e o Storage.'
      );
    }
    throw error;
  }

  const {
    data: { publicUrl },
  } = supabaseAdmin.storage.from(HUB_PET_PHOTOS_BUCKET).getPublicUrl(fileName);

  logger.info('[hub_pet_photo] uploaded', { clinicId, petId, fileName, bytes: file.buffer.length });

  return { url: publicUrl, path: fileName };
}
