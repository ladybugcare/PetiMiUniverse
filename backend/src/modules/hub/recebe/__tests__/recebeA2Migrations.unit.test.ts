import { readFileSync } from 'node:fs';
import path from 'node:path';

const MIGRATIONS = path.resolve(__dirname, '../../../../../database_migrations/petimi_hub');
const read = (file: string) => readFileSync(path.join(MIGRATIONS, file), 'utf8');

describe('migrations A2 do Recebe', () => {
  it('230 amplia purpose e a chave dos segredos sem remover api_key nem incluir purpose sem uso', () => {
    const sql = read('230_hub_recebe_mp_oauth_secrets.sql');
    expect(sql).toContain("'api_key'");
    expect(sql).toContain("'oauth_access_token'");
    expect(sql).toContain("'oauth_refresh_token'");
    expect(sql).not.toContain("'oauth_pkce_verifier'");
    expect(sql).toContain('PRIMARY KEY (config_version_id, purpose)');
  });

  it('231 cria states de uso único com RLS e grants restritos na própria migration', () => {
    const sql = read('231_hub_recebe_mp_oauth_states.sql');
    expect(sql).toContain('hub_recebe_mp_oauth_states');
    expect(sql).toContain('state_hash');
    expect(sql).toContain('verifier_ciphertext_b64');
    expect(sql).toContain('refresh_lease_until');
    expect(sql).toContain('ENABLE ROW LEVEL SECURITY');
    expect(sql).toContain('REVOKE ALL ON TABLE public.hub_recebe_mp_oauth_states FROM PUBLIC');
    expect(sql).toContain('FROM anon');
    expect(sql).toContain('FROM authenticated');
    expect(sql).toContain('GRANT ALL ON TABLE public.hub_recebe_mp_oauth_states TO service_role');
  });

  it('232 registra os estados internos da conexão e não é a dona dos grants de states', () => {
    const sql = read('232_hub_recebe_mp_connection_status.sql');
    expect(sql).toContain("'not_connected'");
    expect(sql).toContain("'authorization_in_progress'");
    expect(sql).toContain("'connected'");
    expect(sql).toContain("'renewal_required'");
    expect(sql).toContain("'reconnect_required'");
    expect(sql).toContain("'charges_disabled'");
    expect(sql).toContain("'verification_required'");
    expect(sql).toContain("'revoked'");
    expect(sql).toContain("'disconnected'");
    expect(sql).not.toContain('hub_recebe_mp_oauth_states');
  });

  it('233 cria RPC atômica, eventos idempotentes e grants só para service_role', () => {
    const sql = read('233_hub_recebe_mp_oauth_rotate_rpc.sql');
    expect(sql).toContain('hub_recebe_mp_rotate_oauth_credentials');
    expect(sql).toContain('SECURITY DEFINER');
    expect(sql).toContain('SET search_path = public');
    expect(sql).toContain('FOR UPDATE');
    expect(sql).toContain('RECEBE_MP_STALE_WRITER');
    expect(sql).toContain('RECEBE_MP_LEASE_EXPIRED');
    expect(sql).toContain('p_access_ciphertext_b64');
    expect(sql).not.toContain('p_access_token');
    expect(sql).toContain('hub_recebe_mp_connect_events');
    expect(sql).toContain('UNIQUE (notification_id)');
    expect(sql).toContain('REVOKE ALL ON FUNCTION public.hub_recebe_mp_rotate_oauth_credentials');
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.hub_recebe_mp_rotate_oauth_credentials');
    expect(sql).toContain('TO service_role');
    expect(sql).toContain('FROM anon');
    expect(sql).toContain('FROM authenticated');
  });
});
