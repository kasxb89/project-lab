import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { readDevelopmentEnvironment, startDevelopment } from './dev-lifecycle.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));

export async function main() {
  const controller = new AbortController();
  const stop = () => controller.abort();
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, stop);
  try {
    const env = await readDevelopmentEnvironment(root);
    const session = await startDevelopment({ root, env, voiceOnly: process.argv.includes('--voice-only'), signal: controller.signal });
    process.exitCode = await session.finished;
  } finally { for (const signal of ['SIGINT', 'SIGTERM']) process.removeListener(signal, stop); }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(() => { console.error('工作台启动失败，请检查本地环境配置和依赖。'); process.exitCode = 1; });
