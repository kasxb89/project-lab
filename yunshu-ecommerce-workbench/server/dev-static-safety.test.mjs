import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'vite';
import config from '../vite.config.ts';

// The only served files are synthetic fixtures under the OS temporary folder.
// envFile/configFile=false prevents Vite from loading the real project .env;
// proxy is removed so this test cannot contact a business or provider server.
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'yunshu-dev-private-files-'));
  const marker = 'SYNTHETIC-PRIVATE-FIXTURE-NEVER-A-REAL-CREDENTIAL';
  const privateFiles = [
    '.env', '.env.local', '.git/config', 'deployment.pem', 'deployment.crt', 'signing.key', 'id_ed25519', 'id_rsa',
    '.data/voice/service-token', '.data/nested/workspace.sqlite', 'nested/.data/voice/service-token',
    'research/requests/raw.json', 'nested/research/trace.log', 'service-token', 'config/api-token.json',
    'verification/live/toapis-balance-before.json', 'verification/live/private-billing.json', 'verification/live/billing-raw.json',
    'verification/live/raw-invoice.json', 'verification/live/private/receipt.json',
    'verification/real-account-pricing-2026-10-28/account-quotes.json',
    'verification/real-account-pricing-ui-2026-10-28/report.json',
    'outputs/owner/account-price-workbook.xlsx',
    'scripts/role-registration-ui-fixture.mjs', 'server/providers/mock.mjs',
    'verification/reports/index.html', 'verification/reports/browser-checks.json', 'verification/reports/screenshot.png',
  ];
  for (const relative of privateFiles) { const file = join(root, relative); await mkdir(dirname(file), { recursive: true }); await writeFile(file, marker); }
  await mkdir(join(root, 'verification/reports'), { recursive: true });
  await writeFile(join(root, 'index.html'), '<main>synthetic app</main>');
  await writeFile(join(root, 'verification/reports/index.html'), '<main>viewable synthetic acceptance report</main>');
  await writeFile(join(root, 'verification/reports/browser-checks.json'), JSON.stringify({ controlledFixture: true }));
  await writeFile(join(root, 'verification/reports/screenshot.png'), 'synthetic screenshot bytes');
  await mkdir(join(root, 'source-assets'), { recursive: true });
  await writeFile(join(root, 'source-assets/reference.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><title>reference</title></svg>');
  let server;
  t.after(async () => { await server?.close(); await rm(root, { recursive: true, force: true }); });
  server = await createServer({ ...config, root, configFile: false, envFile: false, publicDir: false, logLevel: 'silent',
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { ...config.server, port: 0, strictPort: false, proxy: undefined, fs: { ...config.server.fs, allow: [root] } },
  });
  await server.listen();
  const address = server.httpServer.address();
  return { root, marker, privateFiles, base: `http://127.0.0.1:${address.port}` };
}

test('Vite retains default denials and rejects synthetic private files via root and /@fs URLs', async t => {
  assert.equal(config.server.host, '127.0.0.1');
  for (const rule of ['.env', '.env.*', '*.{crt,pem}', '**/.git/**']) assert.ok(config.server.fs.deny.includes(rule));
  const env = await fixture(t);
  for (const relative of env.privateFiles) {
    for (const pathname of ['/' + relative, '/@fs' + join(env.root, relative)]) {
      const response = await fetch(env.base + pathname);
      assert.equal(response.status, 403, `Expected denial for synthetic ${relative} (${pathname.startsWith('/@fs') ? 'fs' : 'root'})`);
      assert.ok(!(await response.text()).includes(env.marker));
    }
  }
});

test('product entry and reference assets remain viewable while every acceptance report is blocked', async t => {
  const env = await fixture(t);
  const entry = await fetch(env.base + '/');
  assert.equal(entry.status, 200); assert.match(await entry.text(), /synthetic app/);
  const reference = await fetch(env.base + '/source-assets/reference.svg');
  assert.equal(reference.status, 200); assert.match(await reference.text(), /<svg/);
  for (const suffix of ['index.html', 'browser-checks.json', 'screenshot.png']) {
    const report = await fetch(env.base + '/verification/reports/' + suffix);
    assert.equal(report.status, 403);
  }
});
