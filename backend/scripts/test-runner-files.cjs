/**
 * Classifica os arquivos de teste do backend pelo runner que cada um importa.
 * Jest, Vitest e node:test convivem em `src/`; cada arquivo roda em exatamente um runner.
 */
const fs = require('node:fs');
const path = require('node:path');

const BACKEND_ROOT = path.resolve(__dirname, '..');
const SRC = path.join(BACKEND_ROOT, 'src');
const TEST_FILE = /\.test\.ts$/;
const VITEST_IMPORT = /from\s+['"]vitest['"]/;
const NODE_TEST_IMPORT = /from\s+['"]node:test['"]/;

function walk(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (TEST_FILE.test(entry.name)) out.push(full);
  }
  return out;
}

function classifyTestFiles() {
  const files = walk(SRC, []).sort();
  const result = { jest: [], vitest: [], node: [] };
  for (const file of files) {
    const source = fs.readFileSync(file, 'utf8');
    if (VITEST_IMPORT.test(source)) result.vitest.push(file);
    else if (NODE_TEST_IMPORT.test(source)) result.node.push(file);
    else result.jest.push(file);
  }
  return result;
}

module.exports = { classifyTestFiles, BACKEND_ROOT };

if (require.main === module) {
  const c = classifyTestFiles();
  const rel = (f) => path.relative(BACKEND_ROOT, f);
  const mode = process.argv[2];
  if (mode && c[mode]) {
    process.stdout.write(c[mode].map(rel).join('\n'));
  } else {
    process.stdout.write(
      `jest=${c.jest.length} vitest=${c.vitest.length} node=${c.node.length}\n`,
    );
  }
}
