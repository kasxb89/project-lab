const MAX_BYTES = 24 * 1024 * 1024;
const MAX_DURATION = 300;
const PEAK_COUNT = 512;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const invalid = () => new Error('无法读取这份本地音频的真实波形');
const cancelled = signal => { if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new DOMException('波形读取已取消', 'AbortError'); };
function localMediaUrl(assetId, value) {
  if (!uuid.test(assetId || '') || typeof value !== 'string') throw invalid();
  const path = `/api/assets/${assetId}/file`;
  // The server's explicit local-playback route bypasses optional OSS redirects.
  // All other queries, credentials and external addresses stay forbidden.
  if (value !== path && value !== path + '?playback=local') throw invalid();
  return value;
}
async function readBounded(response, signal) {
  const length = response.headers.get('content-length');
  if (length !== null && (!/^\d+$/.test(length) || Number(length) <= 0 || Number(length) > MAX_BYTES)) throw invalid();
  const reader = response.body?.getReader(); if (!reader) throw invalid();
  const chunks = []; let size = 0, complete = false;
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    while (true) {
      cancelled(signal); const result = await reader.read(); cancelled(signal);
      if (result.done) { complete = true; break; }
      if (!(result.value instanceof Uint8Array)) throw invalid();
      size += result.value.byteLength; if (size > MAX_BYTES) throw invalid();
      chunks.push(result.value);
    }
    if (!size || length !== null && size !== Number(length)) throw invalid();
    const bytes = new Uint8Array(size); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return bytes.buffer;
  } finally {
    signal?.removeEventListener('abort', abort);
    if (!complete) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
function defaultContext() {
  const Audio = globalThis.AudioContext || globalThis.webkitAudioContext;
  // Waveforms need no speaker connection or playback activation. A low decode
  // rate keeps this analysis bounded for the caller's <=300-second asset.
  return Audio ? new Audio({ sampleRate: 8000 }) : null;
}

/** The caller must first limit trusted asset duration to <=300 seconds.
 * All peaks come from decoded local PCM; failure never fabricates a waveform.
 */
export async function loadTimelineWaveform({ assetId, url, signal, fetchImpl = fetch, createContext = defaultContext }) {
  cancelled(signal); const address = localMediaUrl(assetId, url); let context, response;
  try {
    response = await fetchImpl(address, { signal, credentials: 'same-origin', redirect: 'error' }); cancelled(signal);
    if (!response.ok || response.redirected) throw invalid();
    const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (type && !/^(?:audio\/[a-z0-9.+-]+|video\/(?:mp4|quicktime|webm)|application\/octet-stream)$/.test(type)) throw invalid();
    const bytes = await readBounded(response, signal); cancelled(signal);
    context = createContext(); if (!context?.decodeAudioData) throw new Error('当前浏览器不支持读取音频波形');
    const decoded = await context.decodeAudioData(bytes); cancelled(signal);
    const { duration, length, numberOfChannels, sampleRate } = decoded;
    if (!Number.isFinite(duration) || duration <= 0 || duration > MAX_DURATION || !Number.isInteger(length) || length <= 0 || !Number.isFinite(sampleRate) || sampleRate <= 0 || sampleRate > 192000 || length > sampleRate * MAX_DURATION || Math.abs(duration - length / sampleRate) > .01 || !Number.isInteger(numberOfChannels) || numberOfChannels < 1 || numberOfChannels > 32) throw invalid();
    const count = Math.min(PEAK_COUNT, length), peaks = Array(count).fill(0);
    for (let channel = 0; channel < numberOfChannels; channel++) {
      cancelled(signal); const samples = decoded.getChannelData(channel);
      if (!(samples instanceof Float32Array) || samples.length !== length) throw invalid();
      for (let index = 0; index < count; index++) {
        const end = Math.floor((index + 1) * length / count); let peak = peaks[index];
        for (let frame = Math.floor(index * length / count); frame < end; frame++) {
          const value = Math.abs(samples[frame]); if (!Number.isFinite(value)) throw invalid();
          if (value > peak) peak = value;
        }
        peaks[index] = Math.min(1, peak);
      }
    }
    cancelled(signal); return { peaks, duration };
  } catch (error) { await response?.body?.cancel().catch(() => {}); throw error; }
  finally { if (context && context.state !== 'closed') await context.close().catch(() => {}); }
}
