/**
 * Supabase local mínimo para testes de integração: PostgREST fixado (test/fiscal-pg/postgrest.sh)
 * sobre o banco de teste + gateway no papel do Kong (/rest/v1 com apikey obrigatória) e do GoTrue
 * (/auth/v1/user: assinatura HS256, expiração e usuário existente em auth.users).
 * Só aceita banco local; nunca aponta para projeto hospedado.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { Pool } from 'pg';

const POSTGREST_SCRIPT = path.resolve(__dirname, '../../../../../../test/fiscal-pg/postgrest.sh');
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export type JwtClaims = Record<string, unknown>;

export type LocalSupabase = {
  url: string;
  postgrestUrl: string;
  anonKey: string;
  serviceRoleKey: string;
  signJwt: (claims: JwtClaims, secret?: string) => string;
  stop: () => Promise<void>;
};

const b64url = (input: Buffer | string) => Buffer.from(input).toString('base64url');

export function signHs256(claims: JwtClaims, secret: string): string {
  const head = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify(claims));
  const sig = createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${sig}`;
}

function verifyHs256(token: string, secret: string): JwtClaims | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [head, body, sig] = parts;
  try {
    if (JSON.parse(Buffer.from(head, 'base64url').toString()).alg !== 'HS256') return null;
    const expected = createHmac('sha256', secret).update(`${head}.${body}`).digest();
    const given = Buffer.from(sig, 'base64url');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString()) as JwtClaims;
    if (typeof claims.exp === 'number' && claims.exp * 1000 <= Date.now()) return null;
    return claims;
  } catch {
    return null;
  }
}

async function freePort(): Promise<number> {
  const srv = http.createServer();
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address() as AddressInfo;
  await new Promise<void>((resolve) => srv.close(() => resolve()));
  return port;
}

async function waitReady(adminPort: number, child: ChildProcess, logs: string[]): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`PostgREST encerrou (código ${child.exitCode}): ${logs.join('').slice(-2000)}`);
    }
    const ok = await new Promise<boolean>((resolve) => {
      http
        .get({ host: '127.0.0.1', port: adminPort, path: '/ready', timeout: 1000 }, (res) => {
          res.resume();
          resolve(res.statusCode === 200);
        })
        .on('error', () => resolve(false));
    });
    if (ok) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`PostgREST não ficou pronto em 30s: ${logs.join('').slice(-2000)}`);
}

export async function startLocalSupabase(opts: { pgUrl: string }): Promise<LocalSupabase> {
  const pg = new URL(opts.pgUrl);
  if (!LOCAL_HOSTS.has(pg.hostname)) {
    throw new Error(`banco de teste precisa ser local (recebido ${pg.hostname})`);
  }
  const bin = execFileSync(POSTGREST_SCRIPT, [], { encoding: 'utf8' }).trim().split('\n').pop()!;
  const secret = randomBytes(32).toString('hex');
  const anonKey = signHs256({ iss: 'supabase', role: 'anon' }, secret);
  const serviceRoleKey = signHs256({ iss: 'supabase', role: 'service_role' }, secret);
  const [restPort, adminPort] = [await freePort(), await freePort()];

  const dbUri = new URL(opts.pgUrl);
  dbUri.username = 'authenticator';
  dbUri.password = '';
  const logs: string[] = [];
  const child = spawn(bin, [], {
    env: {
      PATH: process.env.PATH ?? '',
      PGRST_DB_URI: dbUri.toString(),
      PGRST_DB_SCHEMAS: 'public',
      PGRST_DB_EXTRA_SEARCH_PATH: 'public,extensions',
      PGRST_DB_ANON_ROLE: 'anon',
      PGRST_DB_MAX_ROWS: '1000',
      PGRST_DB_POOL: '10',
      PGRST_JWT_SECRET: secret,
      PGRST_SERVER_HOST: '127.0.0.1',
      PGRST_SERVER_PORT: String(restPort),
      PGRST_ADMIN_SERVER_PORT: String(adminPort),
      PGRST_LOG_LEVEL: 'error',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.on('data', (d) => logs.push(String(d)));
  child.stderr?.on('data', (d) => logs.push(String(d)));
  await waitReady(adminPort, child, logs);

  const authPool = new Pool({ connectionString: opts.pgUrl, max: 2 });
  const knownKeys = new Set([anonKey, serviceRoleKey]);

  const gateway = http.createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const url = new URL(req.url ?? '/', 'http://gateway');
    const apikey = req.headers.apikey;
    if (typeof apikey !== 'string' || apikey === '') {
      return send(401, { message: 'No API key found in request' });
    }
    if (!knownKeys.has(apikey)) return send(401, { message: 'Invalid API key' });

    if (url.pathname.startsWith('/rest/v1/') || url.pathname === '/rest/v1') {
      const headers = { ...req.headers };
      delete headers.host;
      delete headers.apikey;
      if (!headers.authorization) headers.authorization = `Bearer ${apikey}`;
      const upstream = http.request(
        {
          host: '127.0.0.1',
          port: restPort,
          method: req.method,
          path: (url.pathname.slice('/rest/v1'.length) || '/') + url.search,
          headers,
        },
        (up) => {
          res.writeHead(up.statusCode ?? 502, up.headers);
          up.pipe(res);
        },
      );
      upstream.on('error', (e) => send(502, { message: e.message }));
      req.pipe(upstream);
      return;
    }

    if (url.pathname === '/auth/v1/user' && req.method === 'GET') {
      const auth = req.headers.authorization ?? '';
      const claims = verifyHs256(auth.replace(/^Bearer\s+/i, ''), secret);
      if (!claims) return send(401, { code: 401, error_code: 'bad_jwt', msg: 'invalid JWT' });
      if (typeof claims.sub !== 'string') {
        return send(403, { code: 403, error_code: 'bad_jwt', msg: 'invalid claim: missing sub claim' });
      }
      authPool
        .query(
          `select id, aud, role, email, raw_user_meta_data, raw_app_meta_data, created_at
           from auth.users where id::text = $1 and deleted_at is null
             and (banned_until is null or banned_until < now())`,
          [claims.sub],
        )
        .then(({ rows }) => {
          if (rows.length === 0) {
            return send(403, { code: 403, error_code: 'user_not_found', msg: 'User from sub claim in JWT does not exist' });
          }
          const u = rows[0];
          return send(200, {
            id: u.id,
            aud: u.aud,
            role: u.role,
            email: u.email,
            user_metadata: u.raw_user_meta_data,
            app_metadata: u.raw_app_meta_data,
            created_at: u.created_at,
          });
        })
        .catch((e: Error) => send(500, { msg: e.message }));
      return;
    }
    return send(404, { message: 'rota não emulada no gateway de teste' });
  });
  await new Promise<void>((resolve) => gateway.listen(0, '127.0.0.1', resolve));
  const gwPort = (gateway.address() as AddressInfo).port;

  return {
    url: `http://127.0.0.1:${gwPort}`,
    postgrestUrl: `http://127.0.0.1:${restPort}`,
    anonKey,
    serviceRoleKey,
    signJwt: (claims, otherSecret) => signHs256(claims, otherSecret ?? secret),
    stop: async () => {
      await new Promise<void>((resolve) => gateway.close(() => resolve()));
      await authPool.end();
      if (child.exitCode === null) {
        const exited = new Promise((resolve) => child.once('exit', resolve));
        child.kill('SIGTERM');
        await exited;
      }
    },
  };
}
