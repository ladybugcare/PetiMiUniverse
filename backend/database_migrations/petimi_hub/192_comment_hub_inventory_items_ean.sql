-- PetMi Hub — código de barras do item aceita EAN ou SKU externo na mesma coluna.

COMMENT ON COLUMN public.hub_inventory_items.ean IS
  'Código de barras: EAN-8/EAN-13 (dígito verificador na API) ou SKU externo. Único por clínica.';
