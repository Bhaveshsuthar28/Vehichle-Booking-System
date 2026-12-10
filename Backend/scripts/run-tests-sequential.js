import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const testsDir = resolve('tests');
const files = readdirSync(testsDir)
  .filter((f) => f.endsWith('.test.js'))
  .sort();

let failedFiles = 0;

for (const file of files) {
  console.log(`\n=== Running ${file} ===`);
  const res = spawnSync(process.execPath, ['--test', `tests/${file}`], {
    stdio: 'inherit',
    env: process.env,
  });
  if (res.status !== 0) {
    failedFiles += 1;
    process.exitCode = 1;
    break;
  }
}

if (failedFiles === 0) {
  console.log(`\n=== All ${files.length} backend test files passed ===`);
}
