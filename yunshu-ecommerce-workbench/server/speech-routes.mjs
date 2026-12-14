import { readFile, writeFile, unlink, mkdir, open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';
import { HttpError, object, text } from './validation.mjs';
import { voiceoverFingerprint } from './scene-state.mjs';
import { currentOwner, withContext } from './tenant-context.mjs';
import { publicRetailTask } from './workbench-retail-pricing.mjs';
import { isPrivateWhisperConfigured } from './providers/speech.mjs';

const now = () => new Date().toISOString();
const active = task => ['queued', 'running'].includes(task.status);
const UUID = /^[a-f0-9-]{36}$/;
const publicSpeechTask = task => {
  const { providerCost, modelBinding, textPreparation, ycapiPlan, checkpoint, ...result } = publicRetailTask(task);
  if (result.metadata) {
    const { speechUsage, speechPending, snapshot, ...metadata } = result.metadata;
    result.metadata = metadata;
  }
  return result;
};

/** Business-facing speech endpoints; the model worker stays private. */
export function createSpeechRoutes({ store, provider, dataDir, readJson, json, queue, commerce, config = {} }) {
  if (config.commerce?.billing?.enabled && !commerce) throw new Error('声音积分计费需要共享Commerce实例');
  const running = new Map();
  const transcriptions = new Map();
  let closing = false;
  const enrollments = new Set();
  const startingSpeech = new Set();
  const cloudSpeech = () => { const info = provider.speech?.info?.() || {}; return info.paid === true || info.cloud === true || info.provider === 'minimax'; };
  const billable = task => (cloudSpeech() || commerce?.hasPrice(task)) && !(task.metadata?.operation === 'project' && task.settings?.duration === 0);
  function assertExpectedVersion(resource, expectedUpdatedAt) {
    if (expectedUpdatedAt !== undefined && (typeof expectedUpdatedAt !== 'string' || !expectedUpdatedAt || expectedUpdatedAt.length > 100 || resource.updatedAt !== expectedUpdatedAt)) throw new HttpError(409, '配音资料已改变，请重新读取报价并确认', 'SPEECH_INPUT_CHANGED');
  }
  async function reserve(task, quoteFingerprint, checkCurrent) {
    checkCurrent?.();
    if (commerce) await commerce.reserveTask(task, { collection: 'creativeJobs', billable: billable(task), expectedQuoteFingerprint: quoteFingerprint, persistTask: checkCurrent });
    else { checkCurrent?.(); store.creativeJobs.set(task.id, task); await store.persist(); }
  }
  const requireSpeech = () => {
    if (!provider.speech?.info().configured) throw new HttpError(503, '声音服务尚未配置，请启动本地声音服务或配置服务器地址', 'SPEECH_NOT_CONFIGURED');
    return provider.speech;
  };
  async function refreshSpeechChannel() {
    const availability = config.modelAvailability;
    if (availability) { await availability.refresh({ force: Boolean(config.workbenchControl) }); availability.assertFresh(); }
    const info = requireSpeech().info();
    if (config.speechChannelRequired && info.provider !== 'qwen-tts' || info.provider === 'qwen-tts' && availability && !availability.allows(info.model)) throw new HttpError(503, '所选声音模型未在电商-api 渠道启用，请检查后台渠道', 'MODEL_CHANNEL_DISABLED');
  }
  function systemVoice(client, input) {
    try { return client.selectVoice(input); }
    catch (error) { if (error.code === 'INVALID_INPUT') throw new HttpError(400, error.message, 'INVALID_INPUT'); throw error; }
  }
  const roleFor = id => {
    const role = store.records.get(id);
    if (!role || role.type !== 'role' || role.archived) throw new HttpError(404, '角色不存在');
    return role;
  };
  const voiceFor = role => {
    if (role.data.authorized !== true || !role.data.voice?.id) throw new HttpError(400, '请先确认角色素材授权并创建音色');
    return role.data.voice;
  };
  const voiceoverCurrent = (project, scene, role, language) => {
    const saved = project.voiceovers?.[scene.id];
    return saved && saved.language === language && saved.fingerprint === voiceoverFingerprint(scene, role.id, role.data.voice.id) && store.assets.has(saved.assetId);
  };
  const scrub = error => String(error?.message || '声音生成失败，请检查服务状态').replace(/Bearer\s+\S+|\bsk-[\w-]+/gi, '[密钥已隐藏]').replace(/data:[^\s]+/g, '[媒体数据已隐藏]').slice(0, 600);
  const event = async (task, progress, stage) => {
    task.progress = progress; task.stage = stage; task.updatedAt = now();
    task.events.push({ time: task.updatedAt, message: stage, progress }); await store.persist();
  };
  async function outputAsset(task, generated, { scene, maxDuration } = {}, signal) {
    if (!Buffer.isBuffer(generated.bytes) || generated.bytes.length < 44 || generated.bytes.length > 30 * 1024 * 1024 || generated.bytes.toString('ascii', 0, 4) !== 'RIFF' || generated.bytes.toString('ascii', 8, 12) !== 'WAVE') throw new Error('声音服务没有返回有效 WAV 音频');
    const id = crypto.randomUUID(); const file = join(dataDir, 'assets', id);
    await mkdir(join(dataDir, 'assets'), { recursive: true });
    await writeFile(file, generated.bytes, { mode: 0o600 });
    try {
      let duration = await provider.media.duration({ id, name: '生成配音' }, signal, 121);
      if (!Number.isFinite(duration) || duration <= 0 || duration > 120) throw new Error('生成的配音时长无效或超过 120 秒');
      if (maxDuration && duration > maxDuration + 0.03) {
        const rate = duration / maxDuration;
        if (rate > 1.35) throw new Error(`「${scene.title}」配音 ${duration.toFixed(1)} 秒，超过镜头 ${maxDuration.toFixed(1)} 秒；请缩短口播或延长镜头，避免截断对白`);
        const bytes = await provider.media.converted({ id }, 'wav', ['-vn', '-af', `atempo=${rate}`, '-ar', '24000', '-ac', '1', '-c:a', 'pcm_s16le'], signal);
        await writeFile(file, bytes, { mode: 0o600 }); duration = await provider.media.duration({ id }, signal, 121);
      }
      signal?.throwIfAborted();
      const bytes = await readFile(file);
      const asset = { id, kind: 'audio', name: `${scene?.title || task.metadata.roleTitle} · AI 配音.wav`, url: `/api/assets/${id}/file`, mime: 'audio/wav', size: bytes.length, duration,
        source: 'generated', tool: 'speech', taskId: task.id, roleId: task.metadata.roleId, createdAt: now(),
        processing: { method: 'tts-model', tool: 'speech', sourceAssetIds: [task.metadata.referenceAudioId].filter(Boolean), label: `${generated.provider} / ${generated.model}` } };
      store.assets.set(id, asset); task.outputs.push(asset); await store.persist(); return asset;
    } catch (error) { await unlink(file).catch(() => {}); throw error; }
  }
  function launch(task) {
    const controller = new AbortController();
    const promise = withContext({ownerId:task.ownerId,clientSource:task.billing?.clientSource??task.clientSource},()=>queue.enqueue(task.id, async () => {
      if (controller.signal.aborted || task.status === 'cancelled') { await commerce?.finishTask(task, { outcome: 'cancelled' }); return; }
      try {
        await commerce?.assertReservedTask(task, { billable: billable(task) });
        task.status = 'running'; task.executionStartedAt = now(); await event(task, 3, '检查角色音色与声音渠道');
        const speech = requireSpeech();
        const role = task.metadata.operation === 'preset' ? undefined : roleFor(task.metadata.roleId);
        const voice = role ? voiceFor(role) : speech.selectVoice({ presetVoiceId: task.metadata.voiceId, language: task.settings.language });
        const generate = async input => {
          task.billingSubmission = 'unknown'; task.metadata.speechPending = true; await store.persist();
          function recordUsage(result) {
          const actual = result.speechUsage || { ...result.usage, provider: result.provider, model: result.model, requestId: result.requestId };
          if (Number.isInteger(actual.characters) && actual.characters > 0 && actual.characters <= (speech.info().limits?.maxTextCharacters || 1000) * 2) {
            const usage = task.metadata.speechUsage ||= { characters: 0, requests: [] };
            usage.characters += actual.characters;
            usage.requests.push({ ...(actual.requestId ? { requestId: actual.requestId } : {}), characters: actual.characters, provider: actual.provider, model: actual.model });
            task.metadata.speechPending = false; task.billingSubmission = 'submitted';
          }
          }
          let result;
          try { result = await speech.generate(input); }
          catch (error) { if (error.speechUsage) recordUsage(error); await store.persist(); throw error; }
          recordUsage(result);
          if (speech.info().provider !== 'qwen-tts') { task.billingSubmission = 'submitted'; task.metadata.speechPending = false; }
          await store.persist(); return result;
        };
        if (voice.id !== task.metadata.voiceId) throw new Error('角色音色已经改变，请按当前音色重新生成');
        await provider.media.ready(controller.signal);
        if (task.metadata.operation === 'project') {
          const snapshot = task.metadata.snapshot;
          const scenes = snapshot.analysis.scenes.filter(scene => scene.dialogue.trim());
          const voiceovers = {};
          for (const [index, scene] of scenes.entries()) {
            controller.signal.throwIfAborted();
            const current = store.projects.get(snapshot.id);
            if (!current || !current.speech?.enabled || current.speech.roleId !== role.id || current.analysis?.scenes.find(item => item.id === scene.id)?.dialogue !== scene.dialogue) throw new Error('项目或口播已经改变，请按当前分镜重新生成配音');
            const cached = snapshot.voiceovers?.[scene.id];
            if (voiceoverCurrent(snapshot, scene, role, task.settings.language)) { voiceovers[scene.id] = cached; continue; }
            await event(task, 5 + index / scenes.length * 85, `生成镜头 ${index + 1}/${scenes.length} 的配音`);
            const generated = await generate({ voiceId: voice.id, text: scene.dialogue, language: task.settings.language, signal: controller.signal });
            const asset = await outputAsset(task, generated, { scene, maxDuration: scene.end - scene.start }, controller.signal);
            voiceovers[scene.id] = { assetId: asset.id, roleId: role.id, voiceId: voice.id, language: task.settings.language, text: scene.dialogue, duration: asset.duration, fingerprint: voiceoverFingerprint(scene, role.id, voice.id) };
          }
          const current = store.projects.get(snapshot.id);
          if (!current || !current.speech?.enabled || current.speech.roleId !== role.id || JSON.stringify(current.analysis?.scenes) !== JSON.stringify(snapshot.analysis.scenes)) throw new Error('项目分镜已改变；生成的音频保留在素材库，请重新为当前分镜生成配音');
          current.voiceovers = voiceovers; current.updatedAt = now(); delete current.result; store.projects.set(current.id, current);
          task.metadata.voiceovers = voiceovers;
        } else {
          await event(task, 10, '使用已保存音色生成新的口播');
          const generated = await generate({ voiceId: voice.id, text: task.prompt, language: task.settings.language, signal: controller.signal });
          await outputAsset(task, generated, {}, controller.signal);
        }
        controller.signal.throwIfAborted(); task.status = 'succeeded'; await event(task, 100, '配音已保存，可以试听和下载');
      } catch (error) { if (task.status !== 'cancelled') { task.status = 'failed'; task.error = scrub(error); await event(task, task.progress, '配音失败'); } }
      finally { await commerce?.finishTask(task, { outcome: task.status }); await store.persist(); running.delete(task.id); }
    }).catch(async error => { if (task.status !== 'cancelled') { task.status = 'failed'; task.error = scrub(error); await commerce?.finishTask(task, { outcome: 'failed' }); await store.persist(); } running.delete(task.id); }).finally(() => running.delete(task.id)));
    running.set(task.id, { controller, promise });
  }
  function draft(role, body, project) {
    const voice = voiceFor(role), client = requireSpeech(), info = client.info();
    if (voice.provider && voice.provider !== info.provider) throw new HttpError(409, '此角色音色属于原声音渠道，请按当前声音渠道重新选择音色', 'VOICE_PROVIDER_CHANGED');
    const language = body.language === undefined ? 'Chinese' : text(body.language, '配音语言', 40);
    if (!['Chinese','English','Japanese','Korean','German','French','Russian','Portuguese','Spanish','Italian'].includes(language)) throw new HttpError(400, '请选择支持的配音语言');
    object(body, '配音配置');
    const maximum = info.limits?.maxTextCharacters || 1000;
    if (project?.analysis.scenes.some(scene => Array.from(scene.dialogue.trim()).length > maximum)) throw new HttpError(400, `每镜口播最多 ${maximum} 字，请拆分过长对白`);
    const prompt = project ? project.analysis.scenes.filter(scene => scene.dialogue.trim()).map(scene => scene.dialogue).join('\n') : text(body.text, '口播文案', maximum * 2).trim();
    if (!project && Array.from(prompt).length > maximum) throw new HttpError(400, `口播文案最多 ${maximum} 字`);
    if (!prompt) throw new HttpError(400, '请填写口播文案');
    const pendingScenes = project?.analysis.scenes.filter(scene => scene.dialogue.trim() && !voiceoverCurrent(project, scene, role, language));
    const duration = project ? pendingScenes.reduce((sum, scene) => sum + scene.end - scene.start, 0) : undefined;
    // Qwen bills Han characters as two. Reserve the conservative two-per-codepoint
    // bound; settlement always uses the supplier's actual usage.characters.
    const characterCount = (project ? pendingScenes.reduce((sum, scene) => sum + Array.from(scene.dialogue.trim()).length, 0) : Array.from(prompt).length) * (info.provider === 'qwen-tts' ? 2 : 1);
    const task = { id: crypto.randomUUID(), tool: 'speech', prompt, assetIds: [role.data.audioId].filter(Boolean), settings: { language, modelId: info.model || voice.model || info.provider, ...(duration === undefined ? {} : { duration }) }, status: 'queued', progress: 0, stage: '等待声音服务', outputs: [], events: [], mode: info.mode === 'mock' || info.provider === 'mock' ? 'mock' : cloudSpeech() ? 'live' : 'local', billingSubmission: 'none', createdAt: now(), updatedAt: now(),
      metadata: { operation: project ? 'project' : 'single', roleId: role.id, voiceId: voice.id, roleTitle: role.title, referenceAudioId: voice.method === 'system-voice' ? undefined : role.data.audioId, characterCount, ...(project ? { projectId: project.id, snapshot: structuredClone(project) } : {}) } };
    if (info.provider === 'qwen-tts') task.model = { id: info.model, protocol: 'qwen-tts' };
    return task;
  }
  async function start(role, body, project, checkCurrent) {
    await refreshSpeechChannel();
    const task = draft(role, body, project), key = `${role.id}:${project?.id || task.prompt}`;
    const pending = [...store.creativeJobs.values()].find(item => item.tool === 'speech' && active(item) && item.metadata.roleId === role.id && (project ? item.metadata.projectId === project.id : item.prompt === task.prompt));
    if (pending) return pending;
    if (startingSpeech.has(key)) throw new HttpError(409, '相同口播正在创建，请等待原任务', 'SPEECH_TASK_BUSY');
    startingSpeech.add(key);
    try {
      await reserve(task, body.quoteFingerprint, checkCurrent);
      try { checkCurrent?.(); }
      catch (error) { task.status = 'failed'; task.error = error.message; await commerce?.finishTask(task, { outcome: 'failed', submission: 'none' }); await store.persist(); throw error; }
      launch(task); return task;
    }
    finally { startingSpeech.delete(key); }
  }
  function presetDraft(body) {
    object(body, '系统音色配音请求'); const speech = requireSpeech(), info = speech.info();
    if (Object.keys(body).some(key => !['text', 'presetVoiceId', 'language', 'quoteFingerprint'].includes(key))) throw new HttpError(400, '系统音色请求包含不支持的参数', 'INVALID_INPUT');
    if (!info.capabilities?.presetVoices || typeof speech.selectVoice !== 'function') throw new HttpError(503, '当前声音渠道未提供系统音色', 'SPEECH_PRESETS_UNAVAILABLE');
    const selected = systemVoice(speech, { presetVoiceId: body.presetVoiceId, language: body.language });
    const content = text(body.text, '口播文案', (info.limits?.maxTextCharacters || 600) * 2).trim(), count = Array.from(content).length;
    if (!count || count > (info.limits?.maxTextCharacters || 600)) throw new HttpError(400, `口播文案需为1–${info.limits?.maxTextCharacters || 600}字`, 'INVALID_INPUT');
    const date = now();
    return { id: crypto.randomUUID(), tool: 'speech', prompt: content, assetIds: [], model: { id: info.model, protocol: 'qwen-tts' }, settings: { modelId: info.model, language: selected.language }, status: 'queued', progress: 0, stage: '等待云端配音', outputs: [], events: [], mode: 'live', billingSubmission: 'none', createdAt: date, updatedAt: date, metadata: { operation: 'preset', voiceId: selected.id, roleTitle: info.voices.find(voice => voice.id === selected.id)?.name || selected.id, characterCount: count * 2 } };
  }
  async function startPreset(body) {
    await refreshSpeechChannel(); const task = presetDraft(body), key = currentOwner() + ':preset:' + task.metadata.voiceId + ':' + task.settings.language + ':' + task.prompt;
    const previous = [...store.creativeJobs.values()].find(item => item.tool === 'speech' && item.metadata?.operation === 'preset' && active(item) && item.prompt === task.prompt && item.metadata.voiceId === task.metadata.voiceId && item.settings.language === task.settings.language);
    if (previous) return previous;
    if (startingSpeech.has(key)) throw new HttpError(409, '相同配音正在创建，请等待原任务', 'SPEECH_TASK_BUSY');
    startingSpeech.add(key);
    try { await reserve(task, body.quoteFingerprint); launch(task); return task; }
    finally { startingSpeech.delete(key); }
  }
  async function transcribePrompt(request, response) {
    if(closing)throw new HttpError(503, '声音服务正在停止，请稍后重试', 'ASR_UNAVAILABLE');
    const body = await readJson(request); object(body, '语音转写请求');
    if(closing)throw new HttpError(503, '声音服务正在停止，请稍后重试', 'ASR_UNAVAILABLE');
    if (typeof body.assetId !== 'string' || !UUID.test(body.assetId)) throw new HttpError(400, '请选择有效的录音素材', 'INVALID_ASR_INPUT');
    const asset = store.assets.get(body.assetId);
    if (!asset || asset.archived) throw new HttpError(404, '录音素材不存在', 'NOT_FOUND');
    if (asset.kind !== 'audio' || !['audio/wav','audio/x-wav','audio/wave','audio/mpeg','audio/mp3','audio/mp4','audio/x-m4a','audio/webm','video/webm','audio/ogg','audio/aac','audio/flac'].includes(asset.mime)) throw new HttpError(400, '语音输入只能转写音频素材', 'INVALID_ASR_INPUT');
    const language = body.language === undefined ? 'zh' : body.language;
    if (language !== null && !['zh','en','ja','ko','de','fr','ru','pt','es','it'].includes(language)) throw new HttpError(400, '转写语言无效', 'INVALID_ASR_INPUT');
    const client = provider.speech;
    if (!isPrivateWhisperConfigured(client)) throw new HttpError(503, '本地语音转写服务尚未配置，请启动本地 Whisper 服务', 'ASR_NOT_CONFIGURED');
    const owner = currentOwner();
    if (transcriptions.has(owner) || transcriptions.size >= 4) throw new HttpError(409, '语音转写正在进行，请等待或取消原录音', 'ASR_BUSY');
    const controller = new AbortController(), signal = controller.signal;
    let source, snapshot, timedOut = false;
    const cancel = () => controller.abort();
    request.once('aborted', cancel); response.once('close', cancel);
    if(request.aborted||response.destroyed)cancel();
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, 120000);
    const bounded = work => new Promise((resolve, reject) => {
      const aborted = () => reject(new Error('cancelled'));
      if (signal.aborted) { reject(new Error('cancelled')); return; }
      signal.addEventListener('abort', aborted, {once:true});
      Promise.resolve(work).then(resolve, reject).finally(() => signal.removeEventListener('abort', aborted));
    });
    const operation = (async () => {
      try {
        signal.throwIfAborted();
        source = await open(join(dataDir, 'assets', asset.id), constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
        const stat = await source.stat();
        if (!stat.isFile() || !stat.size || stat.size > 10 * 1024 * 1024) throw new HttpError(400, '录音需为不超过 10 MB 的有效普通音频文件', 'INVALID_ASR_INPUT');
        const bytes = await source.readFile({signal});
        if (!bytes.length || bytes.length > 10 * 1024 * 1024) throw new HttpError(400, '录音文件大小无效', 'INVALID_ASR_INPUT');
        const copy = {...asset, id:crypto.randomUUID()}; snapshot = join(dataDir, 'assets', copy.id);
        await writeFile(snapshot, bytes, {mode:0o600,flag:'wx',signal});
        await bounded(provider.media.ready(signal));
        let duration, normalized;
        try {
          duration = await bounded(provider.media.duration(copy, signal, 31));
          if (!Number.isFinite(duration) || duration <= 0 || duration > 30) throw new HttpError(400, '语音输入录音最长 30 秒，请重新录制', 'ASR_DURATION_LIMIT');
          normalized = await bounded(provider.media.converted(copy, 'wav', ['-map','0:a:0','-vn','-ac','1','-ar','16000','-c:a','pcm_s16le'], signal));
          if (!Buffer.isBuffer(normalized) || normalized.length <= 44 || normalized.length > 1024 * 1024 || normalized.toString('ascii',0,4) !== 'RIFF' || normalized.toString('ascii',8,12) !== 'WAVE') throw new Error('invalid normalized audio');
        } catch (error) { if (error instanceof HttpError) throw error; throw new HttpError(400, '录音无法解码或没有有效音轨，请重新录制', 'INVALID_ASR_INPUT'); }
        signal.throwIfAborted();
        const result = await bounded(client.transcribe({audio:{bytes:normalized,mime:'audio/wav',name:'prompt.wav'},language,signal}));
        signal.throwIfAborted();
        if (!result || result.provider !== 'whisper-local' || typeof result.text !== 'string' || result.text.length > 12000 || !Number.isFinite(result.duration) || Math.abs(result.duration-duration) > 0.3 || !Array.isArray(result.segments) || result.segments.some(segment=>!Number.isFinite(segment.start)||!Number.isFinite(segment.end)||segment.start<0||segment.end>duration+0.1)) throw new Error('invalid ASR output');
        const current = store.assets.get(asset.id);
        if(!current || current.archived)throw new HttpError(404, '录音素材已失效，未应用转写结果', 'NOT_FOUND');
        // Browser WebM often has no container duration. Keep the trusted probe
        // for subsequent prompt/Canvas/Agent analysis and overwrite upload hints.
        const previousDuration = current.duration, hadDuration = Object.hasOwn(current,'duration');
        current.duration = duration;
        try { await store.persist(); }
        catch {
          if(hadDuration)current.duration=previousDuration;else delete current.duration;
          await store.persist().catch(()=>{});
          throw new HttpError(503, '录音时长保存失败，请稍后重试，原录音仍保留', 'ASR_PERSIST_FAILED');
        }
        signal.throwIfAborted();
        const content = result.text.trim();
        json(response, {status:content?'transcribed':'silent',text:content,duration,language:typeof result.language==='string'&&/^[a-z]{2,3}$/.test(result.language)?result.language:language,provider:'whisper-local'});
      } catch (error) {
        if (signal.aborted) { if (!response.destroyed) throw new HttpError(timedOut?504:499, timedOut?'语音转写超时，请稍后重试':'语音转写已取消',timedOut?'ASR_TIMEOUT':'ASR_CANCELLED'); }
        else if (error instanceof HttpError) throw error;
        else throw new HttpError(503, '本地语音转写未完成，请检查 Whisper 服务后重试', 'ASR_TRANSCRIPTION_FAILED');
      } finally {
        clearTimeout(timer); request.removeListener('aborted',cancel); response.removeListener('close',cancel);
        await source?.close().catch(()=>{}); if(snapshot)await unlink(snapshot).catch(()=>{});
      }
    })();
    transcriptions.set(owner,{controller,promise:operation});
    try { await operation; } finally { transcriptions.delete(owner); }
  }
  return {
    async handle(request, response, path, method) {
      if (['/api/speech/presets', '/api/speech/presets/quote'].includes(path) && method === 'POST') {
        const body = await readJson(request);
        if (path.endsWith('/quote')) { await refreshSpeechChannel(); const task = presetDraft(body); json(response, commerce ? await commerce.quoteTask(task, { billable: true }) : { enabled: false, chargeable: false, credits: 0, components: [], reason: 'billing_disabled' }); }
        else json(response, publicSpeechTask(await startPreset(body)), 202);
        return true;
      }
      if (path === '/api/speech/config' && method === 'GET') {
        try { await refreshSpeechChannel(); } catch (error) { if (config.speechChannelRequired) { json(response, { configured: false, provider: 'qwen-tts', capabilities: { synthesis: false, voiceCloning: false, presetVoices: false }, voices: [], error: error.message }); return true; } throw error; }
        const info = provider.speech?.info?.() || {};
        json(response, { configured: info.configured === true, provider: info.provider, model: info.model, capabilities: info.capabilities || { synthesis: true, voiceCloning: true, presetVoices: false }, voices: info.voices || [], limits: info.limits || {} }); return true;
      }
      if (path === '/api/speech/transcriptions' && method === 'POST') { await transcribePrompt(request,response); return true; }
      if (path === '/api/speech/health' && method === 'GET') {
        const client = provider.speech;
        if (!client?.info().configured) { json(response, { available: false, configured: false, error: '声音服务尚未配置' }); return true; }
        try { json(response, { available: true, ...await client.health({ signal: AbortSignal.timeout(5000) }) }); }
        catch (error) { json(response, { available: false, ...client.info(), error: scrub(error) }); }
        return true;
      }
      const roleRoute = /^\/api\/roles\/([a-f0-9-]{36})\/(voice|speech)(?:\/(quote))?$/.exec(path);
      if (roleRoute) {
        let role = roleFor(roleRoute[1]);
        if (method === 'POST') await refreshSpeechChannel();
        const client = requireSpeech();
        if (!roleRoute[3] && roleRoute[2] === 'voice' && method === 'POST' && client.info().capabilities?.presetVoices) {
          const body = await readJson(request); object(body, '系统音色配置');
          role = roleFor(roleRoute[1]); assertExpectedVersion(role, body.expectedUpdatedAt);
          if (role.data.authorized !== true) throw new HttpError(400, '请确认角色素材使用授权', 'ROLE_AUTHORIZATION_REQUIRED');
          if (enrollments.has(role.id) || [...store.creativeJobs.values()].some(task => task.tool === 'speech' && task.metadata?.roleId === role.id && active(task))) throw new HttpError(409, '此角色正在创建或生成声音，请等待原任务', 'SPEECH_TASK_BUSY');
          const selected = systemVoice(client, { presetVoiceId: body.presetVoiceId, language: body.language, name: role.title });
          role.data.voice = selected; role.updatedAt = now(); store.records.set(role.id, role);
          for (const project of store.projects.values()) if (project.speech?.roleId === role.id) { delete project.voiceovers; delete project.result; project.updatedAt = now(); }
          await store.persist(); json(response, role); return true;
        }
        if (roleRoute[2] === 'voice' && method === 'POST' && client.info().capabilities?.voiceCloning === false) throw new HttpError(400, '当前声音渠道支持系统音色，未接入个人音色克隆', 'VOICE_CLONING_UNAVAILABLE');
        if (roleRoute[3] && roleRoute[2] === 'speech' && method === 'POST') { const task = draft(role, await readJson(request)); json(response, commerce ? await commerce.quoteTask(task, { billable: billable(task) }) : { enabled: false, chargeable: false, credits: 0, components: [], reason: 'billing_disabled' }); return true; }
        if (roleRoute[3] && roleRoute[2] === 'voice' && method === 'POST') {
          const body = await readJson(request); object(body,'声音配置');
          role = roleFor(roleRoute[1]); assertExpectedVersion(role, body.expectedUpdatedAt);
          const audioId = role.data.audioId, checkCurrent = () => { const current = roleFor(roleRoute[1]); assertExpectedVersion(current, body.expectedUpdatedAt); if (body.expectedUpdatedAt !== undefined && current.data.audioId !== audioId) throw new HttpError(409,'参考录音已改变，请重新读取报价','SPEECH_INPUT_CHANGED'); };
          if (role.data.authorized !== true || body.authorizationConfirmed !== true) throw new HttpError(400,'请确认拥有参考录音的使用授权');
          const reference = store.assets.get(role.data.audioId), referenceText = text(body.referenceText,'参考录音逐字稿',2000).trim();
          if (!reference || reference.archived || !reference.mime.startsWith('audio/') || !referenceText) throw new HttpError(400,'请提供参考录音与对应逐字稿');
          await provider.media.ready(); const duration = await provider.media.duration(reference,undefined,31), minimum = client.info().limits?.cloneMinSeconds || 3;
          if (duration < minimum || duration > 30) throw new HttpError(400,`声音克隆录音需为${minimum}–30秒`);
          const info = client.info(), task = {tool:'voice-clone',prompt:referenceText,mode:info.mode==='mock'?'mock':cloudSpeech()?'live':'local',settings:{modelId:info.model||info.provider}};
          const cached = role.data.voice?.id && role.data.voice.referenceText === referenceText && role.data.voice.referenceAudioId === reference.id;
          checkCurrent(); const quote = commerce?await commerce.quoteTask(task,{billable:billable(task),queryOnly:Boolean(cached)}):{enabled:false,chargeable:false,credits:0,components:[],reason:'billing_disabled'}; checkCurrent(); json(response,quote);return true;
        }
        if (roleRoute[3]) return false;
        if (method === 'POST' && roleRoute[2] === 'voice') {
          const body = await readJson(request); object(body, '声音配置');
          role = roleFor(roleRoute[1]); assertExpectedVersion(role, body.expectedUpdatedAt);
          const audioId = role.data.audioId, checkCurrent = () => { const current = roleFor(roleRoute[1]); assertExpectedVersion(current, body.expectedUpdatedAt); if (body.expectedUpdatedAt !== undefined && current.data.audioId !== audioId) throw new HttpError(409,'参考录音已改变，请重新读取报价','SPEECH_INPUT_CHANGED'); };
          if (role.data.authorized !== true || body.authorizationConfirmed !== true) throw new HttpError(400, '请确认拥有参考录音的使用授权');
          const reference = store.assets.get(role.data.audioId);
          if (!reference || reference.archived || !reference.mime.startsWith('audio/')) throw new HttpError(400, '请先为角色选择参考录音');
          const referenceText = text(body.referenceText, '参考录音逐字稿', 2000).trim(); if (!referenceText) throw new HttpError(400, '请填写与参考录音完全一致的文字');
          await provider.media.ready();
          const minimum = client.info().limits?.cloneMinSeconds || 3;
          const duration = await provider.media.duration(reference, undefined, 31); if (duration < minimum || duration > 30) throw new HttpError(400, `声音克隆录音需为 ${minimum}–30 秒，建议清晰单人录音 10–15 秒`);
          checkCurrent();
          if (role.data.voice?.id && role.data.voice.referenceText === referenceText && role.data.voice.referenceAudioId === reference.id) { json(response, role); return true; }
          if (role.data.voice?.id) throw new HttpError(409, '已有音色仍绑定原录音；请先移除旧音色，再创建新音色');
          if (enrollments.has(role.id)) throw new HttpError(409, '此角色正在创建音色，请等待完成');
          if ([...store.creativeJobs.values()].some(task => task.tool === 'voice-clone' && task.metadata?.roleId === role.id && task.billingSubmission === 'unknown')) throw new HttpError(409, '原音色创建结果尚未确认，请先核对服务商记录', 'AMBIGUOUS_UPSTREAM_SUBMISSION');
          enrollments.add(role.id);
          let billingTask, providerStarted = false;
          try {
          const bytes = await provider.media.converted(reference, 'wav', ['-vn', '-ar', '24000', '-ac', '1', '-c:a', 'pcm_s16le']);
          checkCurrent();
          const info = client.info();
          billingTask = { id: crypto.randomUUID(), tool: 'voice-clone', prompt: referenceText, mode: info.mode === 'mock' ? 'mock' : cloudSpeech() ? 'live' : 'local', settings: { modelId: info.model || info.provider }, status: 'running', billingSubmission: 'none', outputs: [], createdAt: now(), updatedAt: now(), metadata: { roleId: role.id } };
          const track = cloudSpeech() || commerce?.hasPrice(billingTask);
          if (track) await reserve(billingTask, body.quoteFingerprint, checkCurrent);
          checkCurrent();
          if (track) { billingTask.billingSubmission = 'unknown'; await store.persist(); }
          checkCurrent(); providerStarted = true;
          const created = await client.createVoice({ name: role.title, reference: { bytes, mime: 'audio/wav', name: 'reference.wav' }, referenceText, language: body.language || 'Chinese', authorizationConfirmed: true });
          if (track) { billingTask.billingSubmission = 'submitted'; billingTask.metadata.voiceId = created.id; await store.persist(); }
          try { checkCurrent(); } catch { throw new HttpError(503,'音色创建结果需要核对：角色资料已改变，未绑定到新资料','SPEECH_CREATE_RESULT_CHANGED'); }
          role.data.voice = { id: created.id, provider: created.provider, model: created.model, referenceText, referenceAudioId: reference.id, createdAt: now() }; role.updatedAt = now();
          store.records.set(role.id, role); billingTask.status = 'succeeded'; await store.persist(); await commerce?.finishTask(billingTask, { outcome: 'succeeded' }); json(response, role, 201); return true;
          } catch (error) { if (billingTask && store.creativeJobs.has(billingTask.id)) { if (!providerStarted && error.code === 'SPEECH_INPUT_CHANGED') billingTask.billingSubmission = 'none'; billingTask.status = 'failed'; billingTask.error = scrub(error); await commerce?.finishTask(billingTask, { outcome: 'failed' }); await store.persist(); } if (error instanceof HttpError) throw error; throw new HttpError(['BAD_REQUEST','INVALID_INPUT'].includes(error.code) ? 400 : 503, scrub(error), 'SPEECH_CREATE_FAILED'); }
          finally { enrollments.delete(role.id); }
        }
        if (method === 'DELETE' && roleRoute[2] === 'voice') {
          if (enrollments.has(role.id)) throw new HttpError(409, '此角色正在创建音色，请等待完成');
          const voice = voiceFor(role); if ([...store.creativeJobs.values()].some(task => task.tool === 'speech' && task.metadata.voiceId === voice.id && active(task))) throw new HttpError(409, '此音色正在生成，请先取消任务');
          await client.deleteVoice(voice.id); delete role.data.voice; role.updatedAt = now(); store.records.set(role.id, role);
          for (const project of store.projects.values()) if (project.speech?.roleId === role.id) { delete project.voiceovers; delete project.result; project.updatedAt = now(); store.projects.set(project.id, project); }
          await store.persist(); json(response, role); return true;
        }
        if (method === 'POST' && roleRoute[2] === 'speech') { json(response, publicSpeechTask(await start(role, await readJson(request))), 202); return true; }
      }
      const projectRoute = /^\/api\/projects\/([a-f0-9-]{36})\/speech(?:\/(quote))?$/.exec(path);
      if (projectRoute && method === 'POST') {
        await refreshSpeechChannel();
        const body = await readJson(request); object(body, '项目配音配置');
        const project = store.projects.get(projectRoute[1]); if (!project) throw new HttpError(404, '项目不存在');
        const checkCurrent = () => { const current = store.projects.get(projectRoute[1]); if (!current) throw new HttpError(404,'项目不存在'); assertExpectedVersion(current, body.expectedUpdatedAt); }; checkCurrent();
        if (!project.speech?.enabled || !project.analysis?.scenes.length || !project.settings.audio) throw new HttpError(400, '请开启角色配音、完成分镜并启用成片声音');
        if ([...store.jobs.values()].some(job => job.projectId === project.id && active(job))) throw new HttpError(409, '项目正在分析或生成，请完成后再生成配音');
        const role = roleFor(project.speech.roleId);
        if (projectRoute[2]) { const task = draft(role, body, project), quote = commerce ? await commerce.quoteTask(task, { billable: billable(task) }) : { enabled: false, chargeable: false, credits: 0, components: [], reason: 'billing_disabled' }; checkCurrent(); json(response, quote); return true; }
        json(response, publicSpeechTask(await start(role, body, project, checkCurrent)), 202); return true;
      }
      const taskRoute = /^\/api\/creative\/jobs\/([a-f0-9-]{36})\/(cancel|retry|quote)$/.exec(path);
      const task = taskRoute && store.creativeJobs.get(taskRoute[1]);
      if (task?.tool === 'speech' && method === 'POST') {
        if (taskRoute[2] !== 'cancel') await refreshSpeechChannel();
        if (taskRoute[2] === 'quote') {
          const body = await readJson(request); if (body.action !== 'retry') throw new HttpError(409,'声音任务没有可查询的上游任务ID，请核对原记录','NO_SUBMISSION_RECORD');
          if (task.billingSubmission === 'unknown' && (cloudSpeech() || commerce?.hasPrice(task))) throw new HttpError(409,'原配音提交结果不明，请先核对服务商记录','AMBIGUOUS_UPSTREAM_SUBMISSION');
          const role = task.metadata.operation === 'preset' ? undefined : roleFor(task.metadata.roleId), project = task.metadata.projectId ? store.projects.get(task.metadata.projectId) : undefined;
          const next = task.metadata.operation === 'preset' ? presetDraft({ text: task.prompt, presetVoiceId: task.metadata.voiceId, language: task.settings.language }) : draft(role,{text:task.prompt,language:task.settings.language},project);
          json(response,commerce?await commerce.quoteTask(next,{billable:billable(next)}):{enabled:false,chargeable:false,credits:0,components:[],reason:'billing_disabled'});return true;
        }
        if (taskRoute[2] === 'cancel') {
          if (!active(task)) throw new HttpError(409, '任务已经结束');
          const worker = running.get(task.id); worker?.controller.abort(); task.status = 'cancelled'; queue.cancelQueued?.(task.id); if (worker) await commerce?.finishTask(task, { outcome: 'cancelled' }); await event(task, task.progress, '配音已取消'); json(response, publicSpeechTask(task)); return true;
        }
        if (active(task)) throw new HttpError(409, '原配音仍在进行中');
        const role = task.metadata.operation === 'preset' ? undefined : roleFor(task.metadata.roleId); const project = task.metadata.projectId ? store.projects.get(task.metadata.projectId) : undefined;
        if (task.metadata.projectId && !project) throw new HttpError(404, '项目不存在');
        if (task.billingSubmission === 'unknown' && (cloudSpeech() || commerce?.hasPrice(task))) throw new HttpError(409, '原配音提交结果不明，请先核对服务商记录，不能重复提交', 'AMBIGUOUS_UPSTREAM_SUBMISSION');
        const body = request.headers['content-type'] || request.headers['transfer-encoding'] || Number(request.headers['content-length']) > 0 ? await readJson(request) : {}; json(response, publicSpeechTask(task.metadata.operation === 'preset' ? await startPreset({ text: task.prompt, presetVoiceId: task.metadata.voiceId, language: task.settings.language, quoteFingerprint: body.quoteFingerprint }) : await start(role, { text: task.prompt, language: task.settings.language, quoteFingerprint: body.quoteFingerprint }, project)), 202); return true;
      }
      return false;
    },
    recoverQueued() { for (const task of store.maps.creativeJobs.values()) if (task.tool === 'speech' && task.status === 'queued' && !task.executionStartedAt) withContext({ownerId:task.ownerId,clientSource:task.billing?.clientSource??task.clientSource}, () => launch(task)); },
    async adminCancel(id) {
      const task = store.creativeJobs.get(id);
      if (!task || task.tool !== 'speech') throw new HttpError(404, '声音任务不存在', 'NOT_FOUND');
      if (!active(task)) throw new HttpError(409, '任务已经结束');
      const worker = running.get(task.id); worker?.controller.abort(); task.status = 'cancelled'; queue.cancelQueued?.(task.id);
      if (worker) await commerce?.finishTask(task, { outcome: 'cancelled' });
      await event(task, task.progress, '配音已取消'); return publicSpeechTask(task);
    },
    async close() { closing=true; for (const item of running.values()) item.controller.abort(); for(const item of transcriptions.values())item.controller.abort(); await Promise.allSettled([...transcriptions.values()].map(item=>item.promise)); },
  };
}
