import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import {
  DADOS_DE_ENDPOINTS,
  nfceEndpoint,
  nfeEndpoint,
  nfseEndpoint,
  perfilTlsDoHost,
} from 'sinete/transport';
import { criarIdentidadeSim, criarRelogioFixo, POC_ROOT, salvarArtefato } from './env.js';

interface PkgInfo {
  name: string;
  version: string;
  license: string;
  type?: string;
  hasNativeGyp: boolean;
  engines?: Record<string, string>;
}

function coletarPacotes(nodeModulesDir: string): PkgInfo[] {
  const results: PkgInfo[] = [];
  const entries = fs.readdirSync(nodeModulesDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(nodeModulesDir, entry.name);
    if (entry.name.startsWith('@') && entry.isDirectory()) {
      for (const sub of fs.readdirSync(full, { withFileTypes: true })) {
        const subDir = path.join(full, sub.name);
        const pkgPath = path.join(subDir, 'package.json');
        if (fs.existsSync(pkgPath)) {
          const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
          results.push({
            name: pkg.name,
            version: pkg.version,
            license: typeof pkg.license === 'string' ? pkg.license : JSON.stringify(pkg.license),
            type: pkg.type,
            hasNativeGyp: fs.existsSync(path.join(subDir, 'binding.gyp')),
            engines: pkg.engines,
          });
        }
      }
    } else if (entry.isDirectory()) {
      const pkgPath = path.join(full, 'package.json');
      if (fs.existsSync(pkgPath)) {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        results.push({
          name: pkg.name,
          version: pkg.version,
          license: typeof pkg.license === 'string' ? pkg.license : JSON.stringify(pkg.license),
          type: pkg.type,
          hasNativeGyp: fs.existsSync(path.join(full, 'binding.gyp')),
          engines: pkg.engines,
        });
      }
    }
  }
  return results.sort((a, b) => a.name.localeCompare(b.name));
}

async function main() {
  console.log('=== ETAPA 0A — AUDITORIA TÉCNICA SINETE ===\n');
  console.log(`Node runtime local: ${process.version}`);

  // 1. Dependências transitivas de produção (árvore de sinete@0.8.0)
  const nm = path.join(POC_ROOT, 'node_modules');
  const allPkgs = coletarPacotes(nm);
  const sineteTree = allPkgs.filter(
    (p) =>
      p.name === 'sinete' ||
      p.name.startsWith('@sinete/') ||
      p.name === 'fflate' ||
      p.name === 'node-forge',
  );
  const sineteProdOnly = sineteTree.filter((p) => p.name !== '@sinete/sefaz-sim');
  const nativePkgs = sineteProdOnly.filter((p) => p.hasNativeGyp);

  console.log('\n1. Pacotes de produção na árvore sinete@0.8.0:');
  for (const p of sineteProdOnly) {
    console.log(
      `   - ${p.name}@${p.version} | license=${p.license} | type=${p.type ?? 'cjs'} | native=${p.hasNativeGyp}`,
    );
  }
  console.log(`   Total produção: ${sineteProdOnly.length} pacotes | Binários nativos: ${nativePkgs.length}`);

  // 2. Exports de @sinete/schemas (PL_010f vs PL_010h, NFS-e 1.01)
  const schemasPkg = JSON.parse(
    fs.readFileSync(path.join(nm, '@sinete/schemas/package.json'), 'utf8'),
  );
  const schemaExports = Object.keys(schemasPkg.exports ?? {});
  const hasPL010f = schemaExports.includes('./nfe/PL_010f');
  const hasPL010h = schemaExports.some((e) => e.includes('PL_010h'));
  const nfseSchemas = schemaExports.filter((e) => e.startsWith('./nfse/'));
  console.log('\n2. Cobertura de schemas (@sinete/schemas):');
  console.log(`   - PL_010f presente: ${hasPL010f}`);
  console.log(`   - PL_010h presente: ${hasPL010h} (GAP CONHECIDO: PL_010h v1.03 publicado em 13/11/2026)`);
  console.log(`   - Schemas NFS-e: ${nfseSchemas.join(', ')}`);

  // 3. Compatibilidade CJS runtime (require(esm) no Node) vs TypeScript moduleResolution
  const requireCjs = createRequire(import.meta.url);
  let cjsRequireRuntimeOk = false;
  try {
    const mod = requireCjs('sinete/nfe');
    cjsRequireRuntimeOk = typeof mod.montarNfe === 'function';
  } catch {
    cjsRequireRuntimeOk = false;
  }

  const tmpDir = path.join(POC_ROOT, '.tmp-audit-tsc');
  fs.mkdirSync(tmpDir, { recursive: true });
  fs.writeFileSync(
    path.join(tmpDir, 'probe.ts'),
    "import { montarNfe } from 'sinete/nfe';\nexport const fn = montarNfe;\n",
  );
  let tscNode10Ok = false;
  let tscNodeNextOk = false;
  try {
    execSync(
      'npx tsc .tmp-audit-tsc/probe.ts --noEmit --target ES2022 --module commonjs --moduleResolution node --esModuleInterop --skipLibCheck',
      { cwd: POC_ROOT, stdio: 'pipe' },
    );
    tscNode10Ok = true;
  } catch {
    tscNode10Ok = false;
  }
  try {
    execSync(
      'npx tsc .tmp-audit-tsc/probe.ts --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --esModuleInterop --skipLibCheck',
      { cwd: POC_ROOT, stdio: 'pipe' },
    );
    tscNodeNextOk = true;
  } catch {
    tscNodeNextOk = false;
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });

  console.log('\n3. Compatibilidade CJS / ESM / TypeScript (vs backend/tsconfig.json):');
  console.log(`   - Runtime CJS require('sinete/nfe') no Node ${process.version}: ${cjsRequireRuntimeOk ? 'PASS' : 'FAIL'}`);
  console.log(`   - tsc com backend atual (module=commonjs, moduleResolution=node): ${tscNode10Ok ? 'PASS' : 'FAIL (TS2307 - não resolve exports subpath)'}`);
  console.log(`   - tsc com module=NodeNext, moduleResolution=NodeNext: ${tscNodeNextOk ? 'PASS' : 'FAIL'}`);

  // 4. Segurança do parser PFX (@sinete/cert) em memória + zero fs/console.log
  const relogio = criarRelogioFixo('2026-12-01T14:00:00-03:00');
  const idSim = await criarIdentidadeSim(relogio, '11222333000181');
  const certDistCode = fs.readFileSync(path.join(nm, '@sinete/cert/dist/index.js'), 'utf8');
  const certHasFs = /\bnode:fs\b|from\s+["']fs["']|require\(["']fs["']\)/.test(certDistCode);
  const certHasConsoleLog = /console\.log\(/.test(certDistCode);
  console.log('\n4. Segurança @sinete/cert (A1 em memória):');
  console.log(`   - Round-trip PFX em memória com senha acentuada: ${idSim.pfxRoundTripOk ? 'PASS' : 'FAIL'}`);
  console.log(`   - Usa fs (disco): ${certHasFs ? 'SIM (ALERTA)' : 'NÃO (100% memória)'}`);
  console.log(`   - Usa console.log: ${certHasConsoleLog ? 'SIM (ALERTA)' : 'NÃO'}`);

  // 5. Endpoints SP e NFS-e Nacional + perfis TLS
  const endpoints = {
    versao: DADOS_DE_ENDPOINTS,
    nfeSpHomolog: nfeEndpoint({ ambiente: 'homologacao', uf: 'SP', servico: 'NFeAutorizacao' }).url,
    nfceSpHomolog: nfceEndpoint({ ambiente: 'homologacao', uf: 'SP', servico: 'NFeAutorizacao' }).url,
    nfseSefinHomolog: nfseEndpoint({ ambiente: 'homologacao', api: 'sefin' }).url,
    nfseAdnHomolog: nfseEndpoint({ ambiente: 'homologacao', api: 'adn' }).url,
    tlsSefinHomolog: perfilTlsDoHost('sefin.producaorestrita.nfse.gov.br'),
    tlsNfeSpHomolog: perfilTlsDoHost('homologacao.nfe.fazenda.sp.gov.br'),
    tlsNfceSpHomolog: perfilTlsDoHost('homologacao.nfce.fazenda.sp.gov.br') ?? 'NAO_SONDADO_EM_DADOS',
  };
  console.log('\n5. Endpoints SP / NFS-e Nacional e perfis TLS:');
  console.log(`   - NF-e SP Homolog:  ${endpoints.nfeSpHomolog}`);
  console.log(`   - NFC-e SP Homolog: ${endpoints.nfceSpHomolog}`);
  console.log(`   - SEFIN PR Homolog: ${endpoints.nfseSefinHomolog}`);
  console.log(`   - ADN PR Homolog:   ${endpoints.nfseAdnHomolog}`);
  console.log(`   - TLS SEFIN: renegociacao=${endpoints.tlsSefinHomolog?.certificadoDoCliente}, raiz=${endpoints.tlsSefinHomolog?.nomeDaRaizDoServidor}`);
  console.log(`   - TLS NFe SP: renegociacao=${endpoints.tlsNfeSpHomolog?.certificadoDoCliente}, raiz=${endpoints.tlsNfeSpHomolog?.nomeDaRaizDoServidor}`);
  console.log(`   - TLS NFCe SP: ${typeof endpoints.tlsNfceSpHomolog === 'string' ? endpoints.tlsNfceSpHomolog : 'OK'} (transport.node.ts sempre injeta pemTlsIcpBrasil + TLSv1.2 + renegociação)`);

  const summary = {
    nodeVersion: process.version,
    prodPackagesCount: sineteProdOnly.length,
    nativePackagesCount: nativePkgs.length,
    externalProdDeps: sineteProdOnly.filter((p) => !p.name.startsWith('@sinete/') && p.name !== 'sinete'),
    schemas: { hasPL010f, hasPL010h, nfseSchemas },
    compat: { cjsRequireRuntimeOk, tscNode10Ok, tscNodeNextOk },
    certSecurity: { pfxRoundTripOk: idSim.pfxRoundTripOk, certHasFs, certHasConsoleLog },
    endpoints,
  };
  const outPath = salvarArtefato('audit-sinete-result.json', JSON.stringify(summary, null, 2));
  console.log(`\nResultado salvo em: ${outPath}`);
}

main().catch((err) => {
  console.error('Falha na auditoria:', err);
  process.exit(1);
});
