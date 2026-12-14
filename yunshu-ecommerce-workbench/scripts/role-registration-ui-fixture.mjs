// Controlled UI acceptance fixture. No real provider credentials or user data.
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createApp } from '../server/app.mjs';

const port = Number(process.env.ROLE_FIXTURE_PORT || 4196);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('ROLE_FIXTURE_PORT must be 1024–65535');
const dataDir = await mkdtemp(join(tmpdir(), 'yunshu-role-ui-fixture-'));
const accepted = new Map(), byRequest = new Map();
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const fetchImpl = async (address, options = {}) => {
  const url = new URL(String(address)); options.signal?.throwIfAborted();
  if (url.hostname === 'otp-ui.invalid' && url.pathname === '/send') {
    if (new Headers(options.headers).get('Authorization') !== 'Bearer controlled-ui-otp-bridge-key') throw new Error('Unexpected fixture OTP authorization');
    const body = JSON.parse(options.body);
    await writeFile(join(dataDir, 'controlled-otp-mailbox.json'), JSON.stringify({ controlledFixture:true, noRealDelivery:true, ...body },null,2), {mode:0o600});
    return reply({ok:true});
  }
  if (url.hostname === 'text-ui.invalid' && url.pathname === '/v1/chat/completions') {
    if (new Headers(options.headers).get('Authorization') !== 'Bearer controlled-ui-text-key') throw new Error('Unexpected fixture text authorization');
    const body=JSON.parse(options.body);
    await writeFile(join(dataDir,'controlled-text-request.json'),JSON.stringify({controlledFixture:true,noRealUpstream:true,body},null,2),{mode:0o600});
    return reply({choices:[{finish_reason:'stop',message:{role:'assistant',content:'白色陶瓷杯置于简洁桌面，柔和自然光从侧面照入，镜头缓慢靠近，保持杯体形状与材质一致。画面比例9:16，持续5秒，不添加文字或标志。'}}]});
  }
  if (url.hostname !== 'role-ui.invalid' || !url.pathname.startsWith('/bridge/registrations')) throw new Error('UI fixture blocks every real upstream request');
  if (new Headers(options.headers).get('Authorization') !== 'Bearer controlled-ui-role-bridge-key') throw new Error('Unexpected fixture authorization');
  if (options.method === 'POST' && url.pathname === '/bridge/registrations') {
    const manifest = JSON.parse(options.body.get('request'));
    const prior = byRequest.get(manifest.requestId);
    if (prior) return reply(status(prior));
    const record = { id: 'fixture-' + crypto.randomUUID(), requestId: manifest.requestId, polls: 0 };
    for (const item of manifest.media) if (!(options.body.get(item.field) instanceof Blob)) throw new Error('Missing preflighted fixture media');
    accepted.set(record.id, record); byRequest.set(record.requestId, record);
    await writeFile(join(dataDir, 'controlled-bridge-audit.json'), JSON.stringify({ controlledFixture: true, noRealUpstream: true, accepted: [...accepted.values()], lastManifest: manifest }, null, 2), { mode: 0o600 });
    return reply(status(record));
  }
  const lookup = url.pathname.startsWith('/bridge/registrations/by-request/');
  const id = decodeURIComponent(url.pathname.split('/').at(-1));
  const record = lookup ? byRequest.get(id) : accepted.get(id);
  if (!record) return reply({ status: 'not_found', requestId: id }, 404);
  record.polls++; return reply(status(record));
};
function status(record) { return { id: record.id, requestId: record.requestId, status: record.polls >= 3 ? 'ready' : 'processing', ...(record.polls >= 3 ? { providerRoleId: 'controlled-ui-role-' + record.id } : {}) }; }
const app = await createApp({ dataDir, staticDir: resolve('dist'), providerMode: 'live', stepMs: 20, fetchImpl, identityConfig:{secret:'controlled-ui-identity-secret-at-least-32-characters',secureCookie:false,otpBridge:{url:'https://otp-ui.invalid/send',apiKey:'controlled-ui-otp-bridge-key'}}, providerConfig: { textKey:'controlled-ui-text-key',textBaseUrl:'https://text-ui.invalid/v1',textModel:'fixture-text-model', roleRegistration: { baseUrl: 'https://role-ui.invalid/bridge', apiKey: 'controlled-ui-role-bridge-key', provider: '受控角色协议验收', pollMs: 1200, timeoutMs: 1000, maxWaitMs: 30000 }, commerce: { billing: { enabled: false, prices: [] } } } });
await app.listen(port, '127.0.0.1');
await writeFile(join(dataDir, 'fixture.json'), JSON.stringify({ controlledFixture: true, url: `http://127.0.0.1:${port}`, dataDir, realMediaProbe: true, billingEnabled: false, generationBinding: 'images-only' }, null, 2), { mode: 0o600 });
console.log(JSON.stringify({ controlledFixture: true, url: `http://127.0.0.1:${port}`, dataDir, note: '受控假上游角色协议验收；真实本地FFmpeg预检；没有连接或收费的真实角色服务。' }));
let closed = false;
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, async () => { if (closed) return; closed = true; await app.close(); process.exit(0); });
