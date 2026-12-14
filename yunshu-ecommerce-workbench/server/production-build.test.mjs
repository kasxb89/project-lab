import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyProductionBuild } from '../scripts/verify-production-build.mjs';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'yunshu-production-build-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'assets'));
  await writeFile(join(root, 'index.html'), '<main id="root"></main>');
  await writeFile(join(root, 'assets/app.js'), 'console.log("product");');
  return root;
}
test('production build admits the product but rejects accidental reports and demo assets', async t => {
  const root = await fixture(t);
  assert.equal((await verifyProductionBuild(root)).status, 'passed');
  for (const name of ['verification', 'fixtures', 'demo', 'outputs']) {
    await mkdir(join(root, name));
    await assert.rejects(verifyProductionBuild(root), /非产品目录/);
    await rm(join(root, name), { recursive: true });
  }
});
test('production build rejects demo-generation controls even inside a compiled bundle', async t => {
  const root = await fixture(t);
  await writeFile(join(root, 'assets/app.js'), 'const label="载入演示项目";');
  await assert.rejects(verifyProductionBuild(root), /演示生成入口/);
});
