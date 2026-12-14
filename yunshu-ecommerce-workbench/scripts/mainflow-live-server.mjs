// Root/operator starts this script explicitly. It does not generate anything on startup.
import { chmod, copyFile, mkdir, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createApp } from '../server/app.mjs';
import { createMainflowLiveGuard, SELF_IMPOSED_LIMITS } from './mainflow-live-guard.mjs';

try { process.loadEnvFile('.env'); } catch (error) { if (error.code !== 'ENOENT') throw new Error('本地环境配置无法加载。'); }
process.umask(0o077);
const dataDir = resolve('.data/live-mainflow-2026-10-21');
const imageKey = process.env.IMAGE_API_KEY?.trim(), videoKey = process.env.VIDEO_API_KEY?.trim();
if (!imageKey || !videoKey) throw new Error('本次主流程需要本地 IMAGE_API_KEY 与 VIDEO_API_KEY。');
const imageBaseUrl = 'https://toapis.cn/v1';
const videoBaseUrl = process.env.VIDEO_API_BASE_URL?.trim() || 'https://metaso.cn/api/minimax';
await stat(resolve('dist/index.html')).catch(() => { throw new Error('缺少 dist/index.html，请先构建前端。'); });
await mkdir(join(dataDir, 'voice'), { recursive: true, mode: 0o700 });
let localSpeechTokenCopied = false;
try {
  const source = resolve('.data/voice/service-token');
  const info = await stat(source);
  if (!info.isFile() || info.size < 1 || info.size > 1024) throw new Error('本地声音服务凭据文件无效。');
  const destination = join(dataDir, 'voice/service-token');
  await copyFile(source, destination); await chmod(destination, 0o600); localSpeechTokenCopied = true;
} catch (error) { if (error.code !== 'ENOENT') throw new Error('本地声音服务凭据无法安全复制。'); }
const providerConfig = {
  imageProvider: 'toapis', imageBaseUrl, imageKey, imageModel: 'gpt-image-2', storyboardImageResolution: '1k',
  videoBaseUrl, videoKey, videoModel: 'MiniMax-H3',
  // These calls intentionally use the same ToAPIs account, not an unrelated
  // TEXT/ANALYSIS credential left in the user's normal deployment environment.
  textBaseUrl: imageBaseUrl, textKey: imageKey, textModel: 'kimi-k2.6',
  analysisProvider: 'openai-compatible', analysisBaseUrl: imageBaseUrl, analysisKey: imageKey, analysisModel: 'kimi-k2.6', analysisMaxOutputTokens: 4096,
  speechProvider: 'local-http', speechBaseUrl: 'http://127.0.0.1:4191', asrEnabled: localSpeechTokenCopied,
  ffmpegPath: process.env.FFMPEG_PATH,
  modelRoutes: {}, roleRegistration: {}, commerce: { billing: { enabled: false, prices: [] } },
};
const fetchImpl = await createMainflowLiveGuard({ ledgerPath: join(dataDir, 'mainflow-request-ledger.json'), image: { baseUrl: imageBaseUrl, apiKey: imageKey }, video: { baseUrl: videoBaseUrl, apiKey: videoKey } });
const app = await createApp({ dataDir, staticDir: resolve('dist'), providerMode: 'live', providerConfig, fetchImpl, identityRequired: false, taskConcurrency: 1 });
try { await app.listen(4198, '127.0.0.1'); } catch { await app.close(); throw new Error('主流程服务端口 4198 无法监听。'); }
console.log(JSON.stringify({ url: 'http://127.0.0.1:4198', dataDir, mode: 'live', models: { image: 'toapis-image', video: 'minimax-h3', text: 'kimi-k2.6' }, selfImposedLimits: SELF_IMPOSED_LIMITS, monetaryBudgetCny: null, localSpeechTokenCopied, note: '真实服务；不会自动创建任务。持久次数不因重启或失败返还；次数上限不是供应商金额上限。支付与云端角色关闭。' }));
let closing = false;
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, async () => { if (closing) return; closing = true; await app.close(); process.exit(0); });
