import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { currentOwner } from './tenant-context.mjs';
import { HttpError } from './validation.mjs';
import { createTextInputSnapshots } from './text-input-snapshots.mjs';
import { deepseekMediaBudget } from './deepseek-media-budget.mjs';
import { runLocalMedia } from './media-concurrency.mjs';
import { isPrivateWhisperConfigured } from './providers/speech.mjs';

const flights = new Map();
const digest = value => createHash('sha256').update(value).digest('hex');
const invalid = () => { throw new HttpError(409, '项目素材或分析设置与已冻结请求不一致，请重新报价', 'TEXT_INPUT_SNAPSHOT_INVALID'); };
const unavailable = () => { throw new HttpError(503, '此分析接口暂时无法核实人民币原价，未调用模型', 'TEXT_PRICE_UNAVAILABLE'); };
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
const assetIdentity = asset => Object.fromEntries(['id', 'ownerId', 'kind', 'mime', 'name', 'alias', 'size', 'duration', 'width', 'height', 'timestamp', 'fps', 'updatedAt', 'archived'].filter(key => asset[key] !== undefined).map(key => [key, asset[key]]));

/** Prepare and freeze the workbench's actual multimodal request before debit. */
export function createWorkbenchTextInput({ store, provider, dataDir } = {}) {
  const inputs = createTextInputSnapshots({ store, dataDir });
  function route() {
    const client = provider.analysis; let url;
    try { url = new URL(client?.baseUrl); } catch { unavailable(); }
    if (client?.model !== 'deepseek-flash' || typeof client.prepare !== 'function' || url.protocol !== 'https:' || url.hostname !== 'api.deepseek.com' || url.port || url.username || url.password || url.search || url.hash || !['/', '/v1', '/v1/'].includes(url.pathname)) unavailable();
    const speech = client.transcriptClient?.speech;
    if (client.transcriptClient && !isPrivateWhisperConfigured(speech)) unavailable();
    return { client, baseUrl: url.href.replace(/\/+$/, ''), modelId: client.model };
  }
  function assetsFor(job) {
    const project = job.snapshot;
    if (!project || !Array.isArray(project.frameIds) || !Array.isArray(project.assetIds)) invalid();
    return [...new Set([project.referenceId, ...project.frameIds, ...project.assetIds])].map(id => {
      const asset = uuid(id) && store.assets.get(id);
      if (!asset || asset.archived) invalid();
      return asset;
    });
  }
  async function binding(job) {
    const ownerId = currentOwner(), identity = await provider.analysisIdentity(), assets = assetsFor(job), manifest = [];
    if (identity?.fingerprint !== job.analysisIdentity?.fingerprint) invalid();
    for (const asset of assets) {
      let file;
      try {
        const original = JSON.stringify(assetIdentity(asset));
        file = await open(join(dataDir, 'assets', asset.id), constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
        const before = await file.stat({ bigint: true });
        if (!before.isFile() || before.size <= 0n || before.size > 200n * 1024n * 1024n) invalid();
        const version = value => [value.dev, value.ino, value.size, value.mtimeNs, value.ctimeNs].map(String).join(':');
        const hash = createHash('sha256'), buffer = Buffer.allocUnsafe(256 * 1024); let position = 0;
        for (;;) { const { bytesRead } = await file.read(buffer, 0, buffer.length, position); if (!bytesRead) break; position += bytesRead; if (position > 200 * 1024 * 1024) invalid(); hash.update(buffer.subarray(0, bytesRead)); }
        const after = await file.stat({ bigint: true }), current = store.assets.get(asset.id);
        if (version(before) !== version(after) || BigInt(position) !== before.size || !current || current.archived || original !== JSON.stringify(assetIdentity(current))) invalid();
        manifest.push({ ...assetIdentity(asset), fileVersion: version(after), sha256: hash.digest('hex') });
      } catch { invalid(); } finally { await file?.close(); }
    }
    const current = await provider.analysisIdentity();
    if (currentOwner() !== ownerId || current.fingerprint !== identity.fingerprint) invalid();
    return { assets, bindingFingerprint: digest(JSON.stringify({ version: 1, ownerId, kind: 'workbench-analysis', project: job.snapshot, identity, manifest })) };
  }
  async function read(job, { retain = false } = {}) {
    route();
    const source = await binding(job), handle = job.textPreparation;
    if (!handle || handle.bindingFingerprint !== source.bindingFingerprint || job.providerCost?.preparedMedia?.id !== handle.id || job.providerCost.requestHash !== handle.requestHash) invalid();
    const frozen = await inputs.read(handle, { bindingFingerprint: source.bindingFingerprint });
    if (retain) await inputs.retain(handle, job.id);
    return frozen;
  }
  async function quoteCost(job) {
    const { client, baseUrl, modelId } = route(), source = await binding(job);
    const key = JSON.stringify([resolve(dataDir), currentOwner(), source.bindingFingerprint]);
    let pending = flights.get(key);
    if (!pending) {
      pending = (async () => {
        let handle = await inputs.find({ bindingFingerprint: source.bindingFingerprint });
        if (!handle) {
          const prepared = await runLocalMedia(() => client.prepare({ project: structuredClone(job.snapshot), assets: structuredClone(source.assets) }));
          if ((await binding(job)).bindingFingerprint !== source.bindingFingerprint) invalid();
          const budget = deepseekMediaBudget({ requestBody: prepared.requestBody, modelId });
          handle = await inputs.save({ bindingFingerprint: source.bindingFingerprint, requestBody: prepared.requestBody, metadata: prepared.metadata, budget });
        }
        return handle;
      })();
      flights.set(key, pending); void pending.finally(() => { if (flights.get(key) === pending) flights.delete(key); }).catch(() => {});
    }
    const handle = await pending, frozen = await inputs.read(handle, { bindingFingerprint: source.bindingFingerprint });
    job.textPreparation = structuredClone(handle); job.textModel = { id: modelId, protocol: 'openai-chat-completions', provider: 'openai-compatible' };
    return { kind: 'text', modelId, baseUrl, requestBody: frozen.requestBody, preparedMedia: handle, nowMs: Date.now() };
  }
  return { quoteCost, read };
}
