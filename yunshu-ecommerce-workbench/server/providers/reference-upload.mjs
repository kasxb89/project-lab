import { createHash } from 'node:crypto';
import { CompatibleMediaClient, CompatibleMediaError } from './openai-compatible.mjs';
import { referenceUrl } from './native-video-common.mjs';

// This is our private object-storage bridge contract. It is not an Ark or
// DashScope upload API, and it never receives the generation provider's key.
export async function uploadModelReference({ assetId, file, kind, modelId, protocol, bridge = {}, fetchImpl = fetch, signal } = {}) {
  if (!bridge.baseUrl || !bridge.apiKey?.trim()) throw new CompatibleMediaError('本地视频或音频参考尚未配置素材上传服务，请完成配置后再生成', 'REFERENCE_UPLOAD_REQUIRED', 503);
  if (!(file?.bytes instanceof Uint8Array) || !file.bytes.length || !['image', 'video', 'audio'].includes(kind)) throw new CompatibleMediaError('本地参考素材无效', 'INVALID_INPUT', 400);
  const digest = createHash('sha256').update(file.bytes).digest('hex');
  const idempotencyKey = createHash('sha256').update(JSON.stringify({ version: 1, modelId, protocol, assetId, mime: file.mime, digest })).digest('hex');
  const client = new CompatibleMediaClient({ baseUrl: bridge.baseUrl, apiKey: bridge.apiKey, model: 'private-reference-upload', timeoutMs: bridge.timeoutMs || 120000,
    fetchImpl: (address, input) => fetchImpl(address, { ...input, headers: { ...input.headers, 'Idempotency-Key': idempotencyKey } }),
  });
  const body = new FormData();
  for (const [key, value] of Object.entries({ assetId, modelId, protocol, kind, sha256: digest })) body.set(key, value);
  body.set('file', new Blob([file.bytes], { type: file.mime }), file.name || 'reference');
  const result = await client.request('', { method: 'POST', body, signal, maxBytes: 16384 });
  return referenceUrl(result?.url, kind, protocol === 'ark-videos' ? 'ark' : 'dashscope');
}
