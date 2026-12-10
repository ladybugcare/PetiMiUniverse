// frontend/src/services/adminApi.ts
import { apiRequest } from './api';

// Tipos
export interface PendingUnit {
  id: string;
  name: string;
  nickname?: string;
  address: string;
  city: string;
  state: string;
  phone?: string;
  cnpj?: string;
  technical_manager?: string;
  is_main: boolean;
  status: string;
  created_at: string;
  clinic: {
    id: string;
    name: string;
    email: string;
    cnpj?: string;
    phone?: string;
    /** Presente nas respostas da API; usado para fila quando clínica aguarda aprovação */
    status?: string;
  };
}

export interface ActiveUnit {
  id: string;
  name: string;
  nickname?: string;
  address: string;
  city: string;
  state: string;
  phone?: string;
  cnpj?: string;
  technical_manager?: string;
  is_main: boolean;
  status: 'approved' | 'active';
  created_at: string;
  reviewed_at?: string;
  reviewed_by?: string;
  rejection_reason?: string;
  clinic: {
    id: string;
    name: string;
    email: string;
    cnpj?: string;
    phone?: string;
    status: string;
  };
}

export interface CreateUserData {
  name: string;
  email: string;
  user_type: 'clinic' | 'vet' | 'freelancer' | 'supplier' | 'tutor' | 'admin';
  password?: string;
  generate_password?: boolean;
  status: 'active' | 'inactive';
  // Campos específicos
  cnpj?: string;
  clinic_role?: 'admin' | 'manager' | 'staff';
  crmv?: string;
  document_type?: 'CPF' | 'CNPJ';
  document_number?: string;
  phone?: string;
  address?: string;
  city?: string;
  state?: string;
}

export interface CreateUserResponse {
  success: boolean;
  message: string;
  user: {
    id: string;
    name: string;
    email: string;
    type: string;
    status: string;
    profile: any;
  };
  password_sent: boolean;
  is_password_generated: boolean;
}

export interface Admin {
  id: string;
  name: string;
  email: string;
  status: string;
  created_at: string;
  last_sign_in_at?: string | null;
}

export interface ClinicHubSubscription {
  id: string;
  clinic_id: string;
  status: string;
  is_beta: boolean;
  founder_program_member?: boolean;
  access_grant_origin?: string | null;
  beta_free_until: string | null;
  beta_discount_percent: number | null;
  override_monthly_cents: number | null;
  beta_notes: string | null;
  enabled_modules: string[];
  started_at: string;
  canceled_at: string | null;
  base_plan: {
    slug: string;
    name: string;
    max_units: number | null;
    max_users: number | null;
  } | null;
}

export type PatchClinicHubSubscription = {
  is_beta?: boolean;
  founder_program_member?: boolean;
  beta_free_until?: string | null;
  beta_discount_percent?: number | null;
  override_monthly_cents?: number | null;
  beta_notes?: string | null;
  enabled_modules?: string[];
  status?: string;
};

export type SignupProduct = 'hub' | 'shift' | 'unknown';

export interface RecentSignup {
  id: string;
  user_id: string;
  product: SignupProduct;
  name: string | null;
  email: string | null;
  phone: string | null;
  status: string;
  onboarding_completed: boolean;
  created_at: string;
  clinic: {
    id: string;
    name: string;
    email: string | null;
    cnpj: string | null;
    status: string | null;
    created_at: string;
  } | null;
}

// Serviços administrativos
export const adminApi = {
  // Listar unidades pendentes
  getPendingUnits: async (): Promise<{ units: PendingUnit[] }> =>
    apiRequest('/admin/pending-units'),

  // Listar todas as unidades ativas
  getAllActiveUnits: async (): Promise<{ units: ActiveUnit[] }> =>
    apiRequest('/admin/units'),

  // Revisar unidade
  reviewUnit: async (
    id: string,
    approved: boolean,
    rejection_reason?: string
  ): Promise<{ success: boolean; status: string; message: string }> =>
    apiRequest(`/admin/units/${id}/review`, {
      method: 'PATCH',
      body: JSON.stringify({ approved, rejection_reason }),
    }),

  // Criar novo usuário (admin/clinic/vet)
  createUser: async (data: CreateUserData): Promise<CreateUserResponse> => {
    const { user_type } = data;
    return apiRequest(`/admin/users/create/${user_type}`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  // Buscar administradores
  getAdmins: async (): Promise<{ admins: Admin[] }> =>
    apiRequest('/admin/users/admins'),

  // Cadastros recentes Hub + Shift
  getRecentSignups: async (
    product: 'all' | 'hub' | 'shift' = 'all',
    limit = 50,
  ): Promise<{ signups: RecentSignup[]; count: number; product: string }> =>
    apiRequest(`/admin/signups?product=${product}&limit=${limit}`),

  // ===========================================================
  // 🩺 APROVAÇÃO DE VETERINÁRIOS
  // ===========================================================
  
  // Listar veterinários pendentes de aprovação
  getPendingVets: async (): Promise<{ success: boolean; vets: any[]; count: number }> =>
    apiRequest('/vets/pending', {
      method: 'GET',
    }),

  // Aprovar veterinário
  approveVet: async (id: string): Promise<{ success: boolean; message: string }> =>
    apiRequest(`/vets/${id}/approve`, {
      method: 'POST',
    }),

  // Rejeitar veterinário
  rejectVet: async (id: string, reason: string): Promise<{ success: boolean; message: string }> =>
    apiRequest(`/vets/${id}/reject`, {
      method: 'POST',
      body: JSON.stringify({ rejection_reason: reason }),
    }),

  // Solicitar ajustes (opcional)
  requestVetChanges: async (id: string, feedback: string): Promise<{ success: boolean; message: string }> =>
    apiRequest(`/vets/${id}/request-changes`, {
      method: 'POST',
      body: JSON.stringify({ feedback }),
    }),

  // ===========================================================
  // 💼 APROVAÇÃO DE FREELANCERS
  // ===========================================================
  
  // Listar freelancers pendentes de aprovação
  getPendingFreelancers: async (): Promise<{ success: boolean; freelancers: any[]; count: number }> =>
    apiRequest('/freelancers/pending', {
      method: 'GET',
    }),

  // Aprovar freelancer
  approveFreelancer: async (id: string): Promise<{ success: boolean; message: string }> =>
    apiRequest(`/freelancers/${id}/approve`, {
      method: 'POST',
    }),

  // Rejeitar freelancer
  rejectFreelancer: async (id: string, reason: string): Promise<{ success: boolean; message: string }> =>
    apiRequest(`/freelancers/${id}/reject`, {
      method: 'POST',
      body: JSON.stringify({ rejection_reason: reason }),
    }),

  getClinicSubscription: async (
    clinicId: string,
  ): Promise<{ subscription: ClinicHubSubscription; available_modules: string[] }> =>
    apiRequest(`/admin/clinics/${clinicId}/subscription`),

  patchClinicSubscription: async (
    clinicId: string,
    patch: PatchClinicHubSubscription,
  ): Promise<{ subscription: ClinicHubSubscription; available_modules: string[] }> =>
    apiRequest(`/admin/clinics/${clinicId}/subscription`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
};
