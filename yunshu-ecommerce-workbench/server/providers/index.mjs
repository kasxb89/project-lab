import { MockProvider } from './mock.mjs';
import { LiveProvider } from './live.mjs';
import { createSpeechClient } from './speech.mjs';
import { join } from 'node:path';
import { assertProviderMode } from '../provider-mode.mjs';

export function createProvider({ mode = 'live', stepMs, dataDir, config, fetchImpl, mediaFiles, mediaConcurrency } = {}) {
  assertProviderMode(mode, { dataDir });
  const asr = { baseUrl: config?.asrBaseUrl, apiKey: config?.asrKey, tokenFile: config?.asrTokenFile || config?.speechTokenFile || (dataDir ? join(dataDir, 'voice', 'service-token') : undefined), timeoutMs: config?.asrTimeoutMs };
  const recognitionOnly = config?.speechChannelRequired === true && ['local', 'local-http', 'qwen-local'].includes(config?.speechProvider || 'local-http');
  const speech = createSpeechClient({ provider: config?.speechProvider || 'local-http', baseUrl: config?.speechBaseUrl, apiKey: config?.speechKey, model: config?.speechModel, dataDir, tokenFile: config?.speechTokenFile || (dataDir ? join(dataDir, 'voice', 'service-token') : undefined), fetchImpl, timeoutMs: config?.speechTimeoutMs,
    ...(recognitionOnly ? { ...asr, baseUrl: asr.baseUrl || config?.speechBaseUrl } : {}), asr });
  let provider;
  if (mode === 'mock') provider = new MockProvider({ stepMs, dataDir, mediaFiles });
  else if (mode === 'live') provider = new LiveProvider({ dataDir, config, fetchImpl, mediaFiles, speech, mediaConcurrency });
  else throw new Error('PROVIDER_MODE 只支持 mock 或 live');
  provider.speech = speech;
  const originalInfo = provider.info.bind(provider);
  provider.info = () => ({ ...originalInfo(), speech: provider.speech.info() });
  return provider;
}
