import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const compiler = resolve(root, '../node_modules/typescript/bin/tsc');
const build = mkdtempSync(resolve(tmpdir(), 'yunshu-miniprogram-check-'));
try {
  execFileSync(process.execPath, [compiler, '--project', resolve(root, 'tsconfig.json'), '--noEmit', 'false', '--outDir', build], { stdio: 'inherit' });
  writeFileSync(resolve(build, 'package.json'), '{"type":"commonjs"}\n');
  const available=readdirSync(resolve(root,'tests')).filter(file=>file.endsWith('.test.cjs')).sort();
  const requested=process.argv.slice(2);
  if(requested.some(file=>!available.includes(file)))throw new Error('Pass test filenames from miniprogram/tests, without directories.');
  const tests=(requested.length?requested:available).map(file=>resolve(root,'tests',file));
  execFileSync(process.execPath, ['--test', ...tests], {
    stdio: 'inherit', env: { ...process.env, YUNSHU_MINIPROGRAM_BUILD_DIR: build },
  });
} finally { rmSync(build, { recursive: true, force: true }); }
