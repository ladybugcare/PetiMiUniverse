/**
 * Roda os testes do backend escritos em node:test (via tsx), com o mesmo setup de env do Jest.
 */
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { classifyTestFiles, BACKEND_ROOT } = require('./test-runner-files.cjs');

const files = classifyTestFiles().node.map((f) => path.relative(BACKEND_ROOT, f));
if (files.length === 0) {
  console.error('Nenhum arquivo node:test encontrado.');
  process.exit(1);
}

const result = spawnSync(
  process.execPath,
  ['--import', 'tsx', '--import', './src/__tests__/setup.ts', '--test', ...files],
  { cwd: BACKEND_ROOT, stdio: 'inherit' },
);
process.exit(result.status ?? 1);
