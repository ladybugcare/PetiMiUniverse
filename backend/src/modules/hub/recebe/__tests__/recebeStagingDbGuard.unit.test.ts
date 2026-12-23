import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const SCRIPT = path.resolve(__dirname, '../../../../../../scripts/hub-recebe-assert-staging-db.sh');

function run(args: string[], envUrl?: string): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync('bash', [SCRIPT, ...args], {
      encoding: 'utf8',
      env: { ...process.env, RECEBE_STAGING_DB_URL: envUrl ?? '' },
    });
    return { status: 0, stdout, stderr: '' };
  } catch (error) {
    const err = error as { status?: number; stdout?: string; stderr?: string };
    return {
      status: err.status ?? 1,
      stdout: String(err.stdout || ''),
      stderr: String(err.stderr || ''),
    };
  }
}

describe('guarda fail-closed do banco de staging', () => {
  it('aceita somente a referência explícita de staging', () => {
    const result = run([
      '--parse-only',
      'postgresql://postgres:fake@db.afstcbhcbrkvbihtjbww.supabase.co:5432/postgres',
    ]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('staging_ref=afstcbhcbrkvbihtjbww');
    expect(result.stdout).not.toContain('fake');
  });

  it('aborta destino ausente, produção, divergente ou sem referência', () => {
    expect(run(['--parse-only']).status).not.toBe(0);
    expect(
      run(['--parse-only', 'postgresql://postgres:fake@db.jmfvoabsjxjjrxuzhxzh.supabase.co:5432/postgres']).stderr,
    ).toMatch(/produção/);
    expect(
      run(['--parse-only', 'postgresql://postgres:fake@db.abcdefghijklmnop.supabase.co:5432/postgres']).stderr,
    ).toMatch(/divergente/);
    expect(run(['--parse-only', 'postgresql://postgres:fake@localhost:5432/postgres']).stderr).toMatch(
      /não confirmado/,
    );
  });

  it('não usa o vínculo local do Supabase nem imprime a URL', () => {
    const source = readFileSync(SCRIPT, 'utf8');
    expect(source).not.toMatch(/\$\(.*project-ref/);
    expect(source).not.toMatch(/<\s*[^\n]*project-ref/);
    expect(source).toContain('não autoriza a execução');
    expect(source).toContain('afstcbhcbrkvbihtjbww');
    expect(source).toContain('jmfvoabsjxjjrxuzhxzh');
    const result = run([
      '--parse-only',
      'postgresql://postgres:fake@db.afstcbhcbrkvbihtjbww.supabase.co:5432/postgres',
    ]);
    expect(result.stdout).not.toContain('postgresql://');
    expect(result.stderr).not.toContain('postgresql://');
  });
});
