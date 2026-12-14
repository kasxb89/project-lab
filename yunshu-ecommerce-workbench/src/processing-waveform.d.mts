export function loadTimelineWaveform(input: {
  assetId: string;
  url: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  createContext?: () => Pick<AudioContext, 'decodeAudioData' | 'close' | 'state'> | null;
}): Promise<{ peaks: number[]; duration: number }>;
