import { createProcessingAudioMixer } from './processing-audio-mixer.mjs';
import { loadTimelineWaveform } from './processing-waveform.mjs';

const $ = sel => document.querySelector(sel);
const audio = $('audio'), canvas = $('canvas'), report = $('output');
const pen = canvas.getContext('2d'), mixer = createProcessingAudioMixer();
let active, waveform, url;

function draw() {
  pen.clearRect(0, 0, canvas.width, canvas.height);
  if (!waveform) return;
  const scale = canvas.width / waveform.peaks.length;
  const progress = audio.currentTime / waveform.duration;
  waveform.peaks.forEach((p, i) => {
    const half = Math.max(1, p * 120);
    pen.fillStyle = i * scale <= progress * canvas.width ? '#83e7bb' : '#66919d';
    pen.fillRect(i * scale, 130 - half, Math.max(1, scale - 1), 2 * half);
  });
}
$('#file').onchange = async event => {
  const file = event.target.files[0];
  if (!file) return;
  active?.abort();
  active = new AbortController();
  const { signal } = active;
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  if (url) URL.revokeObjectURL(url);
  waveform = null;
  draw();
  report.textContent = '读取音频中…';
  try {
    const result = await loadTimelineWaveform(file, signal);
    if (signal.aborted) return;
    waveform = result;
    audio.src = url = URL.createObjectURL(file);
    report.textContent = result.duration.toFixed(2) + ' 秒 · 点击下方播放器试听';
    draw();
  } catch {
    if (!signal.aborted) report.textContent = '读取失败，请检查格式、时长及文件大小。';
  }
};
audio.ontimeupdate = draw;
canvas.onclick = event => {
  if (waveform) audio.currentTime = waveform.duration * event.offsetX / canvas.clientWidth;
};
async function volume() {
  const value = Number($('#gain').value);
  $('span').textContent = value + '%';
  mixer.setVolume(audio, value / 100);
  try { await mixer.activate(); } catch { report.textContent = '无法启用 Web Audio，请检查浏览器或调低音量。'; }
}
$('#gain').oninput = volume;
audio.onplay = volume;
window.addEventListener('pagehide', event => {
  if (event.persisted) return;
  active?.abort();
  mixer.close();
  if (url) URL.revokeObjectURL(url);
});
