// Only the operator runs this entry point. Startup never submits a model request.
import { mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createApp } from '../server/app.mjs';
import { createI2ILiveGuard, I2I_LIMITS } from './i2i-live-guard.mjs';

try { process.loadEnvFile('.env'); } catch (error) { if (error.code !== 'ENOENT') throw new Error('本地环境配置无法加载。'); }
process.umask(0o077);
const dataDir = resolve('.data/live-i2i-deepseek-2026-10-21'), ownerId = 'i2i-acceptance';
const imageKey = process.env.IMAGE_API_KEY?.trim(), textKey = process.env.DEEPSEEK_API_KEY?.trim();
if (!imageKey || !textKey || process.env.DEEPSEEK_MODEL_ID?.trim() !== 'deepseek-flash') throw new Error('本轮需要 IMAGE_API_KEY、DEEPSEEK_API_KEY 及精确的 DEEPSEEK_MODEL_ID=deepseek-flash。');
const imageBaseUrl = 'https://toapis.cn/v1', textBaseUrl = 'https://api.deepseek.com', model = 'deepseek-flash';
await stat(resolve('dist/index.html')).catch(() => { throw new Error('请先构建前端，缺少 dist/index.html。'); });
await mkdir(dataDir,{recursive:true,mode:0o700});
const sessionPath = join(dataDir,'acceptance-session.json');
let session;
try { session = JSON.parse(await readFile(sessionPath,'utf8')); }
catch (error) {
  if (error.code !== 'ENOENT') throw new Error('验收专用工作区凭据无法加载；不会替换已有凭据。');
  session = {ownerId,token:randomBytes(32).toString('hex'),secret:randomBytes(32).toString('hex')};
  await writeFile(sessionPath,JSON.stringify(session)+'\n',{mode:0o600,flag:'wx'});
}
if (session.ownerId !== ownerId || !/^[a-f0-9]{64}$/.test(session.token) || !/^[a-f0-9]{64}$/.test(session.secret)) throw new Error('验收专用工作区凭据无效。');
const fetchImpl = await createI2ILiveGuard({ledgerPath:join(dataDir,'i2i-request-ledger.json'),image:{baseUrl:imageBaseUrl,apiKey:imageKey},text:{baseUrl:textBaseUrl,apiKey:textKey}});
const providerConfig = {
  imageProvider:'toapis',imageBaseUrl,imageKey,imageModel:'gpt-image-2',storyboardImageResolution:'1k',
  textBaseUrl,textKey,textModel:model,textTimeoutMs:120000,
  analysisProvider:'openai-compatible',analysisBaseUrl:textBaseUrl,analysisKey:textKey,analysisModel:model,analysisMaxOutputTokens:4096,
  ffmpegPath:process.env.FFMPEG_PATH,asrEnabled:false,modelRoutes:{},roleRegistration:{},
  commerce:{billing:{enabled:false,prices:[]}},
};
const app = await createApp({dataDir,staticDir:resolve('dist'),providerMode:'live',providerConfig,fetchImpl,identityRequired:false,
  sessionConfig:{tokens:[{ownerId,token:session.token}],secret:session.secret,allowedOrigins:['http://127.0.0.1:4199']},taskConcurrency:1});
try { await app.listen(4199,'127.0.0.1'); } catch { await app.close(); throw new Error('验收端口 4199 无法监听。'); }
console.log(JSON.stringify({url:'http://127.0.0.1:4199',dataDir,ownerId,models:{image:'gpt-image-2',text:model},limits:I2I_LIMITS,monetaryBudgetCny:null,note:'启动不生成。独立账本；失败、未知结果和重启不返还次数。所有视频/额外媒体创建禁止，DeepSeek仅操作者显式chat或director阶段。'}));
let closing = false;
for (const signal of ['SIGTERM','SIGINT']) process.on(signal,async () => { if (closing) return; closing=true; await app.close(); process.exit(0); });
