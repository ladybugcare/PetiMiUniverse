import type { Request, Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { supabaseAdmin } from '../../config/supabase';
import { uploadHubPetPhotoToStorage } from '../../utils/hubPetPhotoUpload';

const uuidStr = z.string().uuid();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowed = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
    if (allowed.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Apenas PNG, JPG ou WEBP são permitidos.'));
    }
  },
}).single('photo');

/**
 * POST /api/hub/pets/:id/photo?clinic_id=...
 * multipart field `photo` — grava `hub_pets.avatar_url` e devolve `{ url, path }`.
 */
export const postHubPetPhoto = (req: Request, res: Response): void => {
  upload(req, res, async (err: unknown) => {
    if (err) {
      const msg = err instanceof Error ? err.message : 'Erro no upload';
      return res.status(400).json({ error: msg });
    }
    if (!req.file) {
      return res.status(400).json({ error: 'Nenhum arquivo enviado (campo: photo)' });
    }

    const clinicParsed = uuidStr.safeParse(req.query.clinic_id);
    if (!clinicParsed.success) {
      return res.status(400).json({ error: 'clinic_id inválido na query' });
    }

    const petParsed = uuidStr.safeParse(req.params.id);
    if (!petParsed.success) {
      return res.status(400).json({ error: 'id do pet inválido' });
    }

    const clinicId = clinicParsed.data;
    const petId = petParsed.data;

    try {
      const { data: pet, error: petErr } = await supabaseAdmin
        .from('hub_pets')
        .select('id, clinic_id')
        .eq('id', petId)
        .eq('clinic_id', clinicId)
        .is('deleted_at', null)
        .maybeSingle();

      if (petErr) {
        console.error('[hub_pets] photo pet lookup', petErr);
        return res.status(500).json({ error: 'Erro ao validar o pet' });
      }
      if (!pet) {
        return res.status(404).json({ error: 'Pet não encontrado nesta clínica' });
      }

      const uploaded = await uploadHubPetPhotoToStorage(
        {
          buffer: req.file.buffer,
          originalname: req.file.originalname,
          mimetype: req.file.mimetype,
        },
        clinicId,
        petId,
      );

      const { error: updateErr } = await supabaseAdmin
        .from('hub_pets')
        .update({ avatar_url: uploaded.url, updated_at: new Date().toISOString() })
        .eq('id', petId)
        .eq('clinic_id', clinicId);

      if (updateErr) {
        console.error('[hub_pets] photo avatar_url update', updateErr);
        return res.status(500).json({ error: 'Foto enviada, mas não foi possível gravar no pet' });
      }

      return res.status(201).json({ url: uploaded.url, path: uploaded.path });
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'Erro ao enviar imagem';
      console.error('[hub_pets] photo upload', e);
      return res.status(500).json({ error: msg });
    }
  });
};
