import { useEffect, useState } from 'react';
import type { Asset } from '../shared/types';
import { processingPlaybackUrl } from './processing-media-source.mjs';
import { loadTimelineWaveform } from './processing-waveform.mjs';

type Waveform = { peaks: number[]; duration: number };
const cache = new Map<string, Waveform>();
let decoding = 0;
const waiting: (() => void)[] = [];
const abortError = () => new DOMException('波形读取已取消', 'AbortError');
async function decodeOwnedAudio(asset: Asset, signal: AbortSignal) {
  if (signal.aborted) throw abortError();
  if (decoding < 2) decoding++;
  else await new Promise<void>((resolve, reject) => {
    const start = () => { signal.removeEventListener('abort', abort); decoding++; resolve(); };
    const abort = () => { const index = waiting.indexOf(start); if (index >= 0) waiting.splice(index, 1); reject(abortError()); };
    signal.addEventListener('abort', abort, { once: true }); waiting.push(start);
  });
  if (signal.aborted) { decoding--; waiting.shift()?.(); throw abortError(); }
  try { return await loadTimelineWaveform({ assetId: asset.id, url: processingPlaybackUrl(asset), signal }); }
  finally { decoding--; waiting.shift()?.(); }
}

export function TimelineWaveform({ asset, start, end }: { asset?: Asset; start: number; end: number }) {
  const [state, setState] = useState<{ key: string; data?: Waveform; error?: string }>({ key: '' });
  const key = asset ? [asset.id, asset.url, asset.size, asset.duration].join('|') : '';
  useEffect(() => {
    const controller = new AbortController(); let alive = true;
    const isCurrent = () => alive && !controller.signal.aborted;
    if (!asset || asset.archived || !asset.mime.startsWith('audio/') || !processingPlaybackUrl(asset)) {
      setState({ key, error: '音频素材不可用' }); return () => { alive = false; controller.abort(); };
    }
    // Bound compressed input and declared duration before allocating a decoder.
    if (!Number.isFinite(asset.duration) || !asset.duration || asset.duration > 300 || (asset.size || 0) > 24 * 1024 * 1024) {
      setState({ key, error: '波形仅解析时长不超过5分钟、大小不超过24MB且时长已核验的音频' });
      return () => { alive = false; controller.abort(); };
    }
    const saved = cache.get(key);
    if (saved) setState({ key, data: saved });
    else {
      setState({ key });
      void decodeOwnedAudio(asset, controller.signal).then(data => {
        if (!isCurrent()) return;
        cache.set(key, data); if (cache.size > 8) cache.delete(cache.keys().next().value!);
        setState({ key, data });
      }).catch(reason => { if (isCurrent()) setState({ key, error: reason instanceof Error ? reason.message : '音频波形读取失败' }); });
    }
    return () => { alive = false; controller.abort(); };
  }, [key]);
  const current = state.key === key ? state : undefined;
  if (!current?.data) return <small className="pc-waveform-status" title={current?.error}>{current?.error ? '波形不可用' : '解析波形…'}</small>;
  const { peaks, duration } = current.data;
  const first = Math.max(0, Math.min(peaks.length - 1, Math.floor(start / duration * peaks.length)));
  const last = Math.max(first + 1, Math.min(peaks.length, Math.ceil(end / duration * peaks.length)));
  const maximum = Math.max(...peaks, 0);
  const visible = peaks.slice(first, last).map(peak => maximum ? peak / maximum : 0);
  return <svg className="pc-audio-waveform" role="img" aria-label="音频真实波形" viewBox={`0 0 ${visible.length} 32`} preserveAspectRatio="none">
    {visible.map((peak, index) => <path key={index} d={`M${index + .5},${16 - peak * 15}v${peak * 30}`} />)}
  </svg>;
}
