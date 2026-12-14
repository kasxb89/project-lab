const MAX_BYTES = 24 * 1024 * 1024;
const MAX_DURATION = 300;
const PEAK_COUNT = 512;
const invalid = () => new Error('无法读取这份本地音频的真实波形');
const cancelled = signal => { if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new DOMException('波形读取已取消', 'AbortError'); };
function defaultContext() {
  const Audio = globalThis.AudioContext || globalThis.webkitAudioContext;
  // Waveforms need no speaker connection or playback activation. A low decode
  // rate keeps this analysis bounded for the caller's <=300-second asset.
  return Audio ? new Audio({ sampleRate: 8000 }) : null;
}

export async function loadTimelineWaveform(file, signal) {
  if (!file?.size || file.size > MAX_BYTES) throw invalid();
  cancelled(signal);
  let context;
  try {
    const bytes = await file.arrayBuffer();
    cancelled(signal);
    context = defaultContext(); if (!context?.decodeAudioData) throw new Error('当前浏览器不支持读取音频波形');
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
  }
  finally { if (context && context.state !== 'closed') await context.close().catch(() => {}); }
}
