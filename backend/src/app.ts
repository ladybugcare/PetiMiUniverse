// backend/src/app.ts
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
// loadEnv.ts é carregado automaticamente quando importamos supabase
import { supabase } from './config/supabase.js';
import { errorHandler } from './middleware/errorHandler.js';
import { generalLimiter, rateLimitBypassMonitor } from './middleware/rateLimiter.js';
import { correlationIdMiddleware } from './middleware/correlationId.js';

// 🔹 Importa rotas
import petRoutes from './routes/pets.js';
import clinicsRoutes from './routes/clinics.js';
import vetsRoutes from './routes/vets.js';
import freelancersRoutes from './routes/freelancers.js';
import demandsRoutes from './routes/demands.js';
import applicationsRoutes from './routes/applications.js';
import authRoutes from './routes/auth.js';
import specialtiesRoutes from './routes/specialties.js';
import marketplaceRoutes from './routes/marketplace.js';
import marketplaceMessagesRoutes from './routes/marketplaceMessages.js';
import unitsRoutes from './routes/units.js';
import clinicUsersRoutes from './routes/clinicUsers.js';
import statisticsRoutes from './routes/statistics.js';
import demandPositionsRoutes from './routes/demandPositions.js';
import adminRoutes from './routes/adminRoutes.js';
import supportTicketsRoutes from './routes/supportTickets.js';
import notificationsRoutes from './routes/notifications.js';
import messagesRoutes from './routes/messages.js';
import messageReportsRoutes from './routes/messageReports.js';
import healthRoutes, { liveHealthHandler, versionHealthHandler } from './routes/health.js';
import demandInvitesRoutes from './routes/demandInvites.js';
import workProofRoutes from './routes/workProof.js';
import hubRoutes from './modules/hub/routes/index.js';
import publicQuotesRoutes from './modules/hub/routes/publicQuotes.js';
import publicComandasRoutes from './modules/hub/routes/publicComandas.js';
import publicChargeBundlesRoutes from './modules/hub/routes/publicChargeBundles.js';
import publicPrescriptionsRoutes from './modules/hub/routes/publicPrescriptions.js';
import publicExamReferralsRoutes from './modules/hub/routes/publicExamReferrals.js';
import publicMercadoPagoRoutes from './modules/hub/routes/publicMercadoPago.js';
import publicRecebeRoutes from './modules/hub/routes/publicRecebe.js';
import publicBoardingCareRoutes from './modules/hub/routes/publicBoardingCare.js';
import publicClinicProfilesRoutes from './modules/hub/routes/publicClinicProfiles.js';
import alexaRouter from './modules/integrations/alexa/alexaRouter.js';
import {
  oauthRouter,
  oauthProtectedResourceHandler,
  oauthAuthorizationServerHandler,
} from './modules/integrations/oauth/oauthRouter.js';
import mcpRouter from './modules/integrations/mcp/mcpRouter.js';

// 🔹 Variáveis de ambiente são carregadas automaticamente por loadEnv.ts
// quando importamos supabase (config/supabase.ts importa './loadEnv')
// Ordem de carregamento: .env.${NODE_ENV}.local > .env.${NODE_ENV} > .env.local > .env

// 🔹 Inicializa o Express
const app = express();

// Reverse proxy (Railway, Vercel, etc.): IP real do cliente para rate limit e logs
app.set('trust proxy', 1);

// 🔹 Helmet.js - Headers de segurança HTTP
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"], // Permite inline styles (necessário para alguns componentes)
        scriptSrc: ["'self'"],
        imgSrc: ["'self'", 'data:', 'https:'], // Permite imagens de qualquer origem HTTPS
        connectSrc: ["'self'", process.env.SUPABASE_URL || 'https://*.supabase.co'],
        fontSrc: ["'self'", 'data:'],
        objectSrc: ["'none'"],
        mediaSrc: ["'self'"],
        frameSrc: ["'none'"],
      },
    },
    crossOriginEmbedderPolicy: false, // Desabilitado para compatibilidade com Supabase
    crossOriginResourcePolicy: { policy: 'cross-origin' }, // Necessário para Supabase Storage
  })
);

// Liveness antes do CORS: probes (Railway, k8s, curl) não enviam Origin; o CORS global bloqueava com 500.
app.get('/health/live', liveHealthHandler);
app.get('/health/version', versionHealthHandler);

// 🔹 Configuração de CORS (com suporte a múltiplos domínios via variáveis de ambiente)
// Lê origens permitidas de variáveis de ambiente
const getAllowedOrigins = (): string[] => {
  const origins: string[] = [];

  // Origens padrão para desenvolvimento
  // HUB_DEV_ONLY=true — não aceita PetMi Shift (3001); só Hub (3002), PetMi Web (3003) e API local (3000)
  // Inclui localhost e 127.0.0.1: Vite do petmi-web usa host 127.0.0.1 (Origin ≠ hostname "localhost").
  if (process.env.NODE_ENV === 'development') {
    const loopbacks = ['localhost', '127.0.0.1'] as const;
    const hubPorts = process.env.HUB_DEV_ONLY === 'true' ? [3000, 3002, 3003] : [3000, 3001, 3002, 3003];
    for (const host of loopbacks) {
      for (const port of hubPorts) {
        origins.push(`http://${host}:${port}`);
      }
    }
  }

  // Origens de staging
  if (process.env.STAGING_ORIGINS) {
    origins.push(...process.env.STAGING_ORIGINS.split(',').map((o) => o.trim()));
  }

  // Origens de produção
  if (process.env.PRODUCTION_ORIGINS) {
    origins.push(...process.env.PRODUCTION_ORIGINS.split(',').map((o) => o.trim()));
  }

  // Frontend URL (pode ser usado em qualquer ambiente)
  if (process.env.FRONTEND_URL) {
    origins.push(process.env.FRONTEND_URL);
  }

  // Hub + API pública (consentimento OAuth MCP é servido na própria API)
  if (process.env.HUB_WEB_URL) origins.push(process.env.HUB_WEB_URL);
  if (process.env.PETMI_HUB_WEB_URL) origins.push(process.env.PETMI_HUB_WEB_URL);
  if (process.env.PETMI_PUBLIC_API_URL) origins.push(process.env.PETMI_PUBLIC_API_URL);
  if (process.env.BACKEND_PUBLIC_URL) origins.push(process.env.BACKEND_PUBLIC_URL);

  // Fallback para origens hardcoded se não houver variáveis de ambiente (compatibilidade)
  if (origins.length === 0) {
    origins.push(
      'http://localhost:3000',
      'http://localhost:3001',
      'http://localhost:3002',
      'http://localhost:3003',
      'http://127.0.0.1:3000',
      'http://127.0.0.1:3001',
      'http://127.0.0.1:3002',
      'http://127.0.0.1:3003',
      'https://peti-vet-git-staging-petivet.vercel.app',
      'https://staging.petivet.com.br',
      'https://peti-vet-petivet.vercel.app',
      'https://petivet.com.br'
    );
  }

  // Dev: sempre liberar loopback do Hub/Vet/site, mesmo com FRONTEND_URL/HUB_WEB_URL setados
  // (evita CORS quando o browser abre 127.0.0.1 em vez de localhost, ou porta alternativa).
  if (process.env.NODE_ENV === 'development' || !process.env.NODE_ENV) {
    origins.push(
      'http://localhost:3000',
      'http://localhost:3001',
      'http://localhost:3002',
      'http://localhost:3003',
      'http://127.0.0.1:3000',
      'http://127.0.0.1:3001',
      'http://127.0.0.1:3002',
      'http://127.0.0.1:3003',
    );
  }

  return origins.filter((origin): origin is string => Boolean(origin));
};

const allowedOrigins = getAllowedOrigins();

const normalizedOrigins = allowedOrigins.map((origin) =>
  origin.replace(/\/$/, '')
);

app.use(
  cors({
    origin: (origin, callback) => {
      // Sem Origin = server-to-server (cron curl, healthchecks, Postman).
      // Browsers sempre enviam Origin em XHR/fetch cross-origin; bloquear
      // no-origin quebra jobs como cash-auto-close-cron em production.
      if (!origin) {
        return callback(null, true);
      }
      
      const normalizedOrigin = origin.replace(/\/$/, '');

      // Dev: acesso pelo IP da rede local (ex.: http://192.168.x.x:3001 no celular)
      const lanPorts =
        process.env.HUB_DEV_ONLY === 'true' ? '3000|3002|3003' : '3000|3001|3002|3003';
      const isLanDevOrigin =
        process.env.NODE_ENV === 'development' &&
        new RegExp(`^http:\\/\\/192\\.168\\.\\d{1,3}\\.\\d{1,3}:(${lanPorts})$`).test(
          normalizedOrigin,
        );

      // Verifica se a origem está na lista de permitidas
      const isAllowed =
        isLanDevOrigin ||
        normalizedOrigins.includes(normalizedOrigin) ||
        allowedOrigins.includes(origin) ||
        allowedOrigins.includes(normalizedOrigin);
      
      if (isAllowed) {
        // Log CORS só se DEBUG_CORS=true (evita flood no terminal em dev)
        if (process.env.DEBUG_CORS === 'true') {
          console.log(`[CORS] Allowed origin: ${origin}`);
        }
        // Retorna a origem exata da requisição para o header CORS
        // Isso garante que o header access-control-allow-origin seja a origem correta
        callback(null, origin);
      } else {
        console.warn(`[CORS] Blocked origin: ${origin}`);
        console.warn(`[CORS] Normalized: ${normalizedOrigin}`);
        console.warn(`[CORS] Allowed origins:`, allowedOrigins);
        callback(new Error('Not allowed by CORS'));
      }
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    // Idempotency-Key: checkout Hub SaaS (FE envia header + body; sem isto o preflight passa
    // mas o browser bloqueia o POST — sintoma "Não foi possível conectar ao servidor").
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-Requested-With',
      'X-Cron-Secret',
      'Idempotency-Key',
      'X-Idempotency-Key',
    ],
    exposedHeaders: ['Content-Range', 'X-Content-Range'],
    maxAge: 86400, // 24h
  })
);

// 🔹 Correlation ID middleware (deve ser um dos primeiros)
app.use(correlationIdMiddleware);

// 🔹 Alexa webhook ANTES de express.json e rate limit — assinatura exige corpo bruto.
app.use('/api/integrations/alexa', alexaRouter);

// 🔹 Sanitização de inputs (proteção contra XSS)
// Aplicar em rotas que recebem dados do usuário
// Nota: Não aplicar em rotas de upload de arquivos (multer precisa do body raw)

// 🔹 Limites de payload por tipo de endpoint
// Limite padrão menor para segurança (10MB)
const defaultLimit = process.env.PAYLOAD_LIMIT_DEFAULT || '10mb';

// Limite maior apenas para endpoints de upload
app.use(express.json({ limit: defaultLimit }));
app.use(express.urlencoded({ limit: defaultLimit, extended: true }));

// Middleware para aumentar limite em rotas específicas de upload
app.use('/vets/upload-crmv', express.json({ limit: '5mb' }));
app.use('/freelancers/upload-certification', express.json({ limit: '5mb' }));
app.use('/marketplace/upload-images', express.json({ limit: '10mb' }));

// 🔹 Rate limiting global (aplicado a todas as rotas)
app.use(rateLimitBypassMonitor);
app.use(generalLimiter);

// 🔹 Rotas principais
app.use('/auth', authRoutes);
app.use('/pets', petRoutes);
app.use('/clinics', clinicsRoutes);
app.use('/vets', vetsRoutes);
app.use('/freelancers', freelancersRoutes);
app.use('/demands', demandsRoutes);
app.use('/applications', applicationsRoutes);
app.use('/specialties', specialtiesRoutes);
app.use('/marketplace', marketplaceRoutes);
app.use('/marketplace/messages', marketplaceMessagesRoutes);
app.use('/units', unitsRoutes);
app.use('/clinic-users', clinicUsersRoutes);
app.use('/statistics', statisticsRoutes);
app.use('/demand-positions', demandPositionsRoutes);
app.use('/admin', adminRoutes);
app.use('/support', supportTicketsRoutes);
app.use('/notifications', notificationsRoutes);
app.use('/api/messages', messagesRoutes);
app.use('/api/messages/admin', messageReportsRoutes);
app.use('/api', demandInvitesRoutes);
app.use('/api', workProofRoutes);
app.use('/api/hub', hubRoutes);
app.use('/api/public', publicQuotesRoutes);
app.use('/api/public', publicComandasRoutes);
app.use('/api/public', publicChargeBundlesRoutes);
app.use('/api/public', publicPrescriptionsRoutes);
app.use('/api/public', publicExamReferralsRoutes);
app.use('/api/public', publicMercadoPagoRoutes);
app.use('/api/public', publicRecebeRoutes);
app.use('/api/public', publicBoardingCareRoutes);
app.use('/api/public', publicClinicProfilesRoutes);

// 🔹 OAuth AS lite (ChatGPT MCP) + metadata discovery
app.get('/.well-known/oauth-protected-resource', oauthProtectedResourceHandler);
app.get('/.well-known/oauth-authorization-server', oauthAuthorizationServerHandler);
app.use('/oauth', oauthRouter);

// 🔹 MCP remote server (Streamable HTTP)
app.use('/mcp', mcpRouter);

app.use('/health', healthRoutes);

// 🔹 Healthcheck melhorado (verifica dependências)
app.get('/', async (req, res) => {
  try {
    // Verificar conexão com Supabase
    const { error: supabaseError } = await supabase.from('clinics').select('id').limit(1);
    
    const health = {
      status: 'healthy',
      message: '🐾 PetMi Shift API is running!',
      timestamp: new Date().toISOString(),
      services: {
        database: supabaseError ? 'unhealthy' : 'healthy',
      },
    };
    
    if (supabaseError) {
      health.status = 'degraded';
      health.services.database = 'unhealthy';
    }
    
    const statusCode = health.status === 'healthy' ? 200 : 503;
    res.status(statusCode).json(health);
  } catch (error) {
    res.status(503).json({
      status: 'unhealthy',
      message: 'Erro ao verificar saúde do sistema',
      timestamp: new Date().toISOString(),
    });
  }
});

// 🔹 Endpoint de teste de conexão com Supabase
app.get('/test-supabase', async (req, res) => {
  const { data, error } = await supabase.from('test').select('*');
  if (error) return res.status(400).json({ error });
  res.json({ data });
});

// 🔹 Swagger API Documentation (apenas em desenvolvimento/staging)
// Carregado dinamicamente para evitar erros se não instalado
if (process.env.NODE_ENV !== 'production') {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const swaggerUi = require('swagger-ui-express');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { swaggerSpec } = require('./config/swagger.js');
    app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec));
  } catch (error) {
    // Swagger não é crítico, apenas log se falhar
    console.warn('Swagger não disponível:', error);
  }
}

// ❌ Fallback para rotas inexistentes
app.use((_req, res) => {
  res.status(404).json({ error: 'Endpoint não encontrado' });
});

// 🔹 Middleware de tratamento de erros global (deve ser o último)
app.use(errorHandler);

// Petmi Recebe — poll leve da inbox (sem broker). Desligado se flag off.
if (process.env.HUB_RECEBE_ENABLED === 'true' && process.env.NODE_ENV !== 'test') {
  const intervalMs = Number(process.env.HUB_RECEBE_INBOX_POLL_MS || 15000);
  setInterval(() => {
    void import('./modules/hub/recebe/recebeInbox.js')
      .then(({ pollRecebeInbox }) => pollRecebeInbox(5))
      .catch((e) => console.warn('[recebe] inbox poll', e));
  }, Math.max(5000, intervalMs)).unref?.();
}

// Hub SaaS billing — poll inbox + conciliação independente (Fase 1B). Requer MERCADOPAGO_ACCESS_TOKEN.
if (process.env.MERCADOPAGO_ACCESS_TOKEN && process.env.NODE_ENV !== 'test') {
  const intervalMs = Number(process.env.HUB_PLATFORM_BILLING_INBOX_POLL_MS || 15000);
  setInterval(() => {
    void import('./modules/hub/hubPlatformBillingProcessor.js')
      .then(({ pollPlatformBillingInbox }) => pollPlatformBillingInbox(5, 'interval'))
      .catch((e) => console.warn('[hub-billing] inbox poll', e));
  }, Math.max(5000, intervalMs)).unref?.();

  const reconcileMs = Number(process.env.HUB_PLATFORM_BILLING_RECONCILE_MS || 300000);
  setInterval(() => {
    void import('./modules/hub/hubPlatformBillingProcessor.js')
      .then(({ runPlatformBillingReconcileSweep }) =>
        runPlatformBillingReconcileSweep({ limit: 25, actorType: 'reconcile' }),
      )
      .catch((e) => console.warn('[hub-billing] reconcile sweep', e));
  }, Math.max(60000, reconcileMs)).unref?.();
}

export default app;
