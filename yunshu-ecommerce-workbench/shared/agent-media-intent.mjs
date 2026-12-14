// This is a bounded analysis intent, never an implicit request to generate media.
export const AGENT_MEDIA_ANALYSIS_PROMPT = '请只分析本轮所附素材，说明可以确认的画面、内容和声音；不沿用之前的导演稿或生成指令，不生成或编辑图片、视频或音频。';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const mimes = new Set(['image/jpeg','image/png','image/webp','image/gif','image/avif','image/bmp','video/mp4','video/quicktime','video/webm','video/x-msvideo','video/avi','video/msvideo','audio/mpeg','audio/mp3','audio/wav','audio/x-wav','audio/wave','audio/mp4','audio/x-m4a','audio/webm','audio/ogg','audio/aac','audio/flac']);
const positive = value => typeof value === 'number' && Number.isFinite(value) && value > 0;
export function validAgentAnalysisAsset(asset) {
  if (!asset || typeof asset.id !== 'string' || !uuid.test(asset.id) || asset.archived || !mimes.has(asset.mime) || !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > 200 * 1024 * 1024) return false;
  // Older server assets may lack dimensions/timing. Do not invent those values
  // or reject them merely for being unknown; the existing analysis preparation
  // decodes the actual local file before any model request. Reject bad facts.
  for (const key of ['width','height']) if (asset[key] !== undefined && (!positive(asset[key]) || !Number.isInteger(asset[key]) || asset[key] > 20000)) return false;
  if (asset.duration !== undefined && (!positive(asset.duration) || asset.duration > 120)) return false;
  if (asset.fps !== undefined && !positive(asset.fps)) return false;
  return true;
}
export function resolveAgentMediaIntent(prompt, assets = []) {
  const invalid = message => { const error = new Error(message); error.status = 400; error.code = 'AGENT_MEDIA_INPUT_INVALID'; throw error; };
  if (prompt !== undefined && typeof prompt !== 'string') invalid('想法需为文字');
  const text = (prompt || '').trim();
  if (text && text !== AGENT_MEDIA_ANALYSIS_PROMPT) return { prompt: text, mediaOnlyAnalysis: false };
  if (!Array.isArray(assets) || !assets.length) invalid('请描述你的想法或选择有效素材');
  if (assets.length > 30 || assets.some(asset => !validAgentAnalysisAsset(asset)) || new Set(assets.map(asset => asset.id)).size !== assets.length) invalid('附件信息无效或超出分析范围，请重新选择；视频和声音分析支持120秒以内的素材');
  return { prompt: AGENT_MEDIA_ANALYSIS_PROMPT, mediaOnlyAnalysis: true };
}
