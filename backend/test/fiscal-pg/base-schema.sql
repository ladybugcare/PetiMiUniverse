-- Schema base mínimo para testar as migrations fiscais em PostgreSQL real.
-- Reproduz apenas as tabelas/colunas do Hub que as migrations 195–206 referenciam
-- (tipos e nulabilidade conferidos no preprod).

-- Roles, grants e default privileges vêm de supabase-bootstrap.sql (aplicado antes).

CREATE TABLE public.clinics (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  cnpj text NOT NULL,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE public.units (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  name text NOT NULL,
  cnpj text,
  address text NOT NULL DEFAULT '-',
  city text NOT NULL DEFAULT '-',
  state text NOT NULL DEFAULT 'SP',
  is_main boolean,
  status text,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);

CREATE TABLE public.hub_guardians (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  full_name text NOT NULL,
  client_kind text NOT NULL DEFAULT 'pf',
  legal_name text,
  tax_id text,
  email text,
  postal_code text,
  state text,
  city text,
  district text,
  street text,
  street_number text,
  complement text,
  client_status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE public.hub_service_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  name text NOT NULL,
  slug text NOT NULL,
  color text NOT NULL DEFAULT '#000',
  display_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);

CREATE TABLE public.hub_service_types (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  code text NOT NULL,
  name text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  service_group text NOT NULL DEFAULT 'geral',
  sale_amount numeric NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE public.hub_inventory_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  item_kind text NOT NULL DEFAULT 'product',
  name text NOT NULL,
  ean text,
  unit_label text,
  sale_amount numeric NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE public.clinic_users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  clinic_id uuid REFERENCES public.clinics(id),
  unit_id uuid REFERENCES public.units(id),
  role text NOT NULL DEFAULT 'CSTAFF',
  operational_areas text[] NOT NULL DEFAULT '{}'::text[],
  status text DEFAULT 'active',
  user_type text DEFAULT 'clinic',
  name text,
  email text,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);
