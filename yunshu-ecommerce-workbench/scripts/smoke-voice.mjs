import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { LocalSpeechClient } from '../server/providers/speech.mjs';

const directory = resolve('.data/voice');
await mkdir(directory, { recursive: true });
const client = new LocalSpeechClient({ tokenFile: resolve(directory, 'service-token') });
const reference = resolve(directory, 'qwen-official-reference.wav');
const referenceText = '甚至出现交易几乎停滞的情况。';
const sourceUrl = 'https://qianwen-res.oss-cn-beijing.aliyuncs.com/Qwen3-TTS-Repo/clone_1.wav';
let bytes;
try { bytes = await readFile(reference); }
catch (error) {
  if (error.code !== 'ENOENT') throw error;
  const response = await fetch(sourceUrl);
  if (!response.ok) throw new Error('无法下载 Qwen 官方演示参考录音');
  bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > 2 * 1024 * 1024 || bytes.toString('ascii', 0, 4) !== 'RIFF') throw new Error('Qwen 示例录音内容无效');
  await writeFile(reference, bytes, { mode: 0o600 });
}
let voice;
try { voice = JSON.parse(await readFile(resolve(directory, 'demo-voice.json'), 'utf8')); await client.getVoice(voice.id); }
catch { voice = await client.createVoice({ name: 'Qwen 官方示例音色（演示）', reference: { bytes, mime: 'audio/wav', name: 'qwen-official-reference.wav' }, referenceText, authorizationConfirmed: true }); await writeFile(resolve(directory, 'demo-voice.json'), JSON.stringify(voice, null, 2)); }
const text = '欢迎来到视频创作工作台。选择你的商品，确认分镜，就能制作新的宣传视频。';
const started = Date.now();
const generated = await client.generate({ voiceId: voice.id, text });
const wallSeconds = (Date.now() - started) / 1000;
const target = resolve(directory, 'demo-clone.wav');
await writeFile(target, generated.bytes, { mode: 0o600 });
const transcriptionStarted = Date.now();
const transcript = await client.transcribe({ audio: { bytes: generated.bytes, mime: 'audio/wav', name: 'demo-clone.wav' }, language: 'zh' });
const report = { testedAt: new Date().toISOString(), backend: (await client.health()).backend, reference: { source: 'Qwen official example; not the user voice', sourceUrl, path: reference, text: referenceText, duration: voice.referenceDuration }, output: { path: target, text, duration: generated.duration, sampleRate: generated.sampleRate, bytes: generated.bytes.length, model: generated.model, metrics: generated.metrics, wallSeconds }, transcription: { ...transcript, elapsedSeconds: (Date.now() - transcriptionStarted) / 1000 }, note: 'ASR text is provisional; speaker similarity and prosody still need human listening.' };
await writeFile(resolve(directory, 'demo-report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ audio: target, duration: generated.duration, wallSeconds, metrics: generated.metrics, transcript: transcript.text, report: resolve(directory, 'demo-report.json') }, null, 2));
