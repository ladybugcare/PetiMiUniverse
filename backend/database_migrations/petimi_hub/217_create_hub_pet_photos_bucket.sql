-- PetMi Hub — bucket público para fotos de perfil do pet (upload via backend com service role).
-- Executar no Supabase após `033_alter_hub_pets_avatar_url.sql` se ainda não existir o bucket.

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'hub-pet-photos',
  'hub-pet-photos',
  true,
  5242880,
  ARRAY['image/jpeg', 'image/jpg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS "Public read hub pet photos" ON storage.objects;

CREATE POLICY "Public read hub pet photos"
ON storage.objects
FOR SELECT
TO public
USING (bucket_id = 'hub-pet-photos');
