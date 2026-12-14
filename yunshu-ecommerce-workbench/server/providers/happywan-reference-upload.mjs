import { createHash } from 'node:crypto';
import { CompatibleMediaClient, CompatibleMediaError } from './openai-compatible.mjs';
import { referenceUrl } from './native-video-common.mjs';

// Model-scoped, private temporary OSS references. The configured channel owns
// the policy request; its API key is never sent to the OSS upload host.
export async function uploadHappyWanReference({ assetId, file, modelId, route, signal, fetchImpl = fetch } = {}) {
  if (!['happywan', 'happywan-prime'].includes(modelId) || route?.protocol !== 'happywan-videos' || route.model !== modelId || typeof assetId !== 'string' || !assetId || !(file?.bytes instanceof Uint8Array) || !file.bytes.length || file.bytes.length > 200 * 1024 * 1024 || !['video/mp4', 'video/quicktime'].includes(file.mime)) throw new CompatibleMediaError('人物替换参考视频无效', 'INVALID_INPUT', 400);
  let base;
  try { base = new URL(route.baseUrl); } catch { throw new CompatibleMediaError('人物替换素材上传地址无效', 'MODEL_NOT_CONFIGURED', 503); }
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash || !['', '/api/v1', '/compatible-mode/v1'].includes(base.pathname.replace(/\/+$/, ''))) throw new CompatibleMediaError('人物替换素材上传须使用当前渠道的 HTTPS 原生接口', 'MODEL_NOT_CONFIGURED', 503);
  base.pathname = '/api/v1';
  const client = new CompatibleMediaClient({ baseUrl: base.href, apiKey: route.apiKey, model: modelId, fetchImpl, timeoutMs: 120000 });
  const policy = (await client.request('/uploads?' + new URLSearchParams({ action: 'getPolicy', model: modelId }), { signal, maxBytes: 16384 }))?.data;
  let host;
  try { host = new URL(policy?.upload_host); } catch { throw new CompatibleMediaError('素材上传凭证缺少有效地址', 'INVALID_RESPONSE'); }
  const text = value => typeof value === 'string' && value.length > 0 && value.length <= 8192 && !/[\x00-\x1f\x7f]/.test(value);
  const maxBytes = Number(policy?.max_file_size_mb) * 1024 * 1024;
  if (host.protocol !== 'https:' || host.username || host.password || host.search || host.hash || host.port && host.port !== '443' || !/^[a-z0-9-]+\.oss-[a-z0-9-]+\.aliyuncs\.com$/i.test(host.hostname) || host.pathname !== '/' || policy.x_oss_object_acl !== 'private' || String(policy.x_oss_forbid_overwrite) !== 'true' || !Number.isFinite(maxBytes) || maxBytes < file.bytes.length || !Number.isFinite(Number(policy.expire_in_seconds)) || Number(policy.expire_in_seconds) <= 0 || !text(policy.policy) || !text(policy.signature) || !text(policy.oss_access_key_id) || !/^dashscope-instant\/[A-Za-z0-9_./-]+$/.test(policy.upload_dir) || policy.upload_dir.split('/').some(part => !part || part === '.' || part === '..')) throw new CompatibleMediaError('素材上传凭证范围无效，未上传原视频', 'INVALID_RESPONSE');
  const name = createHash('sha256').update(assetId).update(file.bytes).digest('hex') + (file.mime === 'video/quicktime' ? '.mov' : '.mp4');
  const key = policy.upload_dir + '/' + name;
  const body = new FormData();
  for (const [field, value] of Object.entries({ OSSAccessKeyId: policy.oss_access_key_id, Signature: policy.signature, policy: policy.policy, 'x-oss-object-acl': 'private', 'x-oss-forbid-overwrite': 'true', key, success_action_status: '200' })) body.set(field, value);
  // OSS requires the file to be the last multipart field.
  body.set('file', new Blob([file.bytes], { type: file.mime }), name);
  const combined = AbortSignal.any([signal, AbortSignal.timeout(120000)].filter(Boolean));
  let response;
  try { response = await fetchImpl(host.href, { method: 'POST', body, signal: combined, redirect: 'error' }); }
  catch { signal?.throwIfAborted(); throw new CompatibleMediaError('参考视频上传中断，请重试；未提交视频生成任务', 'REFERENCE_UPLOAD_FAILED', 502); }
  await response.body?.cancel().catch(() => {});
  if (response.status !== 200) throw Object.assign(new CompatibleMediaError('参考视频上传失败，未提交视频生成任务', 'REFERENCE_UPLOAD_FAILED', 502), { upstreamStatus: response.status });
  return referenceUrl('oss://' + key, 'video', 'dashscope');
}
