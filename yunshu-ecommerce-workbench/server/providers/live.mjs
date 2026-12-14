import { ToApisImageClient } from './toapis.mjs';
import { PoryfImageClient } from './poryf.mjs';
import { MetasoVideoClient, isExplicitMetasoSubmissionRejection } from './metaso.mjs';
import { MediaFiles, saveGeneratedImage } from './media-files.mjs';
import { stagedGenerate, stageValidate } from './staged-generation.mjs';
import { VisionAnalysisClient, VisionAnalysisError } from './analysis.mjs';
import { GeminiVideoAnalysisClient } from './gemini-analysis.mjs';
import { ReferenceAudioTranscriptionClient } from './audio-transcription.mjs';
import { QuotaFallbackImageClient } from './image-fallback.mjs';
import { createHash } from 'node:crypto';
import { MediaConcurrency } from '../media-concurrency.mjs';
import { H3_MAX_TARGET_DURATION } from '../../shared/video-duration-limits.mjs';
import { assertNonSimulatedRecord } from '../simulated-provenance.mjs';

const endpointFingerprint = (provider, client, key) => createHash('sha256').update(JSON.stringify({
  provider, baseUrl: client ? new URL(client.baseUrl).href.replace(/\/+$/, '') : '', model: client?.model || '', key: key?.trim() || '',
})).digest('hex');

function materialReferences(selected) {
  const roleLabels = { image: '图片', product: '商品', person: '人物', background: '背景', audio: '音频' }; const counts = {};
  return selected.map(asset => { const label = roleLabels[asset.kind]; counts[label] = (counts[label] || 0) + 1; return { assetId: asset.id, alias: `@${label}${counts[label]}`, name: asset.name, kind: asset.kind }; });
}
function imageRequest(project, scene, index, byId, selected, materials) {
  const inputs = [scene.frameId && byId.get(scene.frameId), ...selected.filter(asset => asset.kind !== 'audio')].filter(Boolean);
  const unique = [...new Map(inputs.map(asset => [asset.id, asset])).values()];
  const prompt = [
    `为视频第 ${index + 1} 镜生成一张完整画面，不要拼图或文字注释。`,
    ...unique.map((asset, n) => `参考图 ${n + 1}：${asset.kind === 'frame' ? '当前镜头原始关键帧，用于构图' : `${materials.find(item => item.assetId === asset.id)?.alias}「${asset.name}」替换素材`}`),
    `画面：${scene.description}`, `镜头：${scene.camera}`, `替换要求：${scene.replacementPrompt}`,
    project.options.removeText ? '移除画面中的字幕和水印文字。' : '', project.instruction,
  ].filter(Boolean).join('\n');
  return { prompt, inputs: unique };
}
function videoPrompt(project, audioCount) {
  return [
    `生成 ${project.settings.duration} 秒的视频，画面比例 ${project.settings.ratio}。`,
    '视频1为原始创意参考；图片1起依次对应各分镜替换后的目标画面。严格按分镜顺序、时间与动作组织镜头。',
    project.options.preserveCamera ? '保留参考视频的景别与镜头运动。' : '按已确认分镜重新安排镜头运动。',
    project.options.preserveMotion ? '保留参考视频主要动作节奏。' : '按已确认分镜重新设计动作。',
    project.options.removeText ? '画面不添加字幕、标题、标志或水印文字。' : '',
    project.settings.audio ? (project.options.preserveDialogue ? '对白按下方分镜中人工确认的文本生成。' : '按下方分镜生成声音与对白。') : '生成安静画面，成片将移除音轨。',
    ...Array.from({ length: audioCount }, (_, index) => `音频${index + 1}作为声音参考。`),
    ...project.analysis.scenes.map((scene, index) => `图片${index + 1}，${scene.start}–${scene.end}秒：${scene.title}。${scene.description}。镜头：${scene.camera}。对白：${scene.dialogue || '无'}。${scene.replacementPrompt}`),
    project.instruction,
  ].filter(Boolean).join('\n');
}

export class LiveProvider {
  #generationIdentity;
  #analysisIdentity;
  #asrClient;
  constructor({ dataDir, config = {}, fetchImpl = fetch, mediaFiles, speech, mediaConcurrency }) {
    this.config = config;
    this.mediaConcurrency = mediaConcurrency || new MediaConcurrency({ dataDir });
    fetchImpl = this.mediaConcurrency.fetch(fetchImpl);
    this.imageProvider = config.imageProvider || 'toapis';
    if (!['toapis', 'poryf'].includes(this.imageProvider)) throw new Error('IMAGE_PROVIDER 必须为 toapis 或 poryf。');
    const ImageClient = this.imageProvider === 'poryf' ? PoryfImageClient : ToApisImageClient;
    this.image = config.imageKey?.trim() ? new ImageClient({ baseUrl: config.imageBaseUrl, apiKey: config.imageKey, model: config.imageModel, fetchImpl, pollMs: config.pollMs, timeoutMs: config.timeoutMs }) : undefined;
    if (this.imageProvider === 'poryf' && this.image && config.imageFallbackKey?.trim()) {
      const secondary = new ToApisImageClient({ baseUrl: config.imageFallbackBaseUrl, apiKey: config.imageFallbackKey, model: config.imageFallbackModel || 'gpt-image-2', fetchImpl, pollMs: config.pollMs, timeoutMs: config.timeoutMs });
      this.image = new QuotaFallbackImageClient({ primary: this.image, fallback: secondary, primaryConfig: { baseUrl: config.imageBaseUrl || this.image.baseUrl, model: config.imageModel || this.image.model, key: config.imageKey }, fallbackConfig: { baseUrl: config.imageFallbackBaseUrl || secondary.baseUrl, model: config.imageFallbackModel || secondary.model, key: config.imageFallbackKey } });
    }
    this.video = config.videoKey?.trim() ? new MetasoVideoClient({ baseUrl: config.videoBaseUrl, apiKey: config.videoKey, model: config.videoModel, fetchImpl, pollMs: config.pollMs, timeoutMs: config.timeoutMs }) : undefined;
    // Keep credentials and endpoint URLs out of task records and public info.
    // Capture the clients' effective configuration, rather than a mutable config object.
    this.#generationIdentity = Object.freeze({ version: 1,
      imageFingerprint: endpointFingerprint(this.imageProvider, this.image, config.imageKey),
      videoFingerprint: endpointFingerprint('metaso', this.video, config.videoKey),
    });
    const imageClient = this.image;
    this.image = this.mediaConcurrency.wrapClient(imageClient, { kind: 'image', identity: this.#generationIdentity.imageFingerprint,
      ...(imageClient instanceof QuotaFallbackImageClient ? { queryTaskId: taskId => imageClient.sourceForTask(taskId) === 'toapis' ? taskId.slice('toapis_'.length) : undefined } : {}) });
    this.video = this.mediaConcurrency.wrapClient(this.video, { kind: 'video', identity: this.#generationIdentity.videoFingerprint });
    this.media = mediaFiles || new MediaFiles({ dataDir, ffmpegPath: config.ffmpegPath, fetchImpl });
    const AnalysisClient = config.analysisProvider === 'gemini' ? GeminiVideoAnalysisClient : VisionAnalysisClient;
    const transcriptClient = config.asrEnabled && speech ? new ReferenceAudioTranscriptionClient({ dataDir, speechClient: speech, ffmpegPath: config.ffmpegPath }) : undefined;
    this.analysis = config.analysisKey?.trim() ? new AnalysisClient({ dataDir, baseUrl: config.analysisBaseUrl, apiKey: config.analysisKey, model: config.analysisModel, fetchImpl, timeoutMs: config.analysisTimeoutMs ?? config.timeoutMs, pollMs: config.analysisPollMs, fps: config.analysisFps, ffmpegPath: config.ffmpegPath, mediaFiles: this.media, maxScenes: 60, maxOutputTokens: config.analysisMaxOutputTokens || 4096, transcriptClient }) : undefined;
    const analysisInfo = this.analysis?.info();
    const usesAsr = Boolean(this.analysis?.transcriptClient);
    this.#asrClient = usesAsr ? speech : undefined;
    this.#analysisIdentity = Object.freeze({ mode: analysisInfo?.configured ? 'live' : 'unavailable', provider: analysisInfo?.analysisProvider || 'unavailable',
      endpoint: this.analysis?.baseUrl || '', model: this.analysis?.model || '', credential: config.analysisKey?.trim() || '',
      fps: this.analysis?.fps, maxOutputTokens: this.analysis?.maxOutputTokens,
      asr: usesAsr ? { provider: speech?.info().asr?.provider || '', protocol: speech?.info().asr?.protocol || '', ffmpegPath: config.ffmpegPath || '' } : null });
  }
  generationIdentity() { return { ...this.#generationIdentity }; }
  async analysisIdentity() {
    const asrIdentity = await this.#asrClient?.transcriptionIdentity?.();
    return { version: 1, fingerprint: createHash('sha256').update(JSON.stringify({ ...this.#analysisIdentity, asrIdentity: asrIdentity || null })).digest('hex') };
  }
  info() {
    const missing = [!this.config.imageKey?.trim() && 'IMAGE_API_KEY', !this.config.videoKey?.trim() && 'VIDEO_API_KEY'].filter(Boolean);
    const analysisConfigured = Boolean(this.analysis?.info().configured);
    return { mode: 'live', analysisMode: analysisConfigured ? 'live' : 'unavailable', analysisConfigured, analysisModel: this.config.analysisModel || '', imageProvider: this.imageProvider, imageModel: this.config.imageModel || 'gpt-image-2', imageFallback: this.image instanceof QuotaFallbackImageClient ? { provider: 'toapis', model: this.image.fallback.model, fingerprint: this.image.fingerprint('toapis'), trigger: 'explicit-insufficient-quota' } : undefined, videoModel: this.config.videoModel || 'MiniMax-H3', configured: !missing.length, missing, limits: { maxDuration: 30, highResolutionMaxDuration: 15, maxReferenceDuration: 15, maxScenes: 9 }, stagedLimits: { maxDuration: H3_MAX_TARGET_DURATION, maxReferenceDuration: 120, maxScenes: 60, maxSceneDuration: 15, highResolutionMaxSceneDuration: 15 } };
  }
  async analyze(context) {
    if (!this.analysis?.info().configured) throw new VisionAnalysisError('视频分析服务尚未配置，无法分析素材或生成导演稿。', { code: 'ANALYSIS_NOT_CONFIGURED', status: 503 });
    return this.analysis.analyze(context);
  }
  stageValidate(project, assets, operation) { return stageValidate(this, project, assets, operation); }
  validate(project, assets) {
    assertNonSimulatedRecord(project);
    if (!this.info().configured) throw new Error(`请先在本机 .env 填写 ${this.info().missing.join('、')}，然后重启服务。`);
    const { duration, resolution } = project.settings;
    if (!['480p', '768P', '1080p', '2K'].includes(resolution)) throw new Error('秘塔 H3 使用 768P 档位；请将原 720p 设置改为 768P 后生成。');
    const maximum = ['1080p', '2K'].includes(resolution) ? 15 : 30;
    if (!Number.isInteger(duration) || duration < 4 || duration > maximum) throw new Error(`${resolution} 视频需为 4–${maximum} 整数秒。`);
    if (project.analysis.scenes.length > 9) throw new Error('H3 最多接收 9 张参考图，当前版本每个分镜生成一张图，请将分镜合并至 9 个以内。');
    const selected = project.assetIds.map(id => assets.find(asset => asset.id === id));
    const materials = materialReferences(selected); const byId = new Map(assets.map(asset => [asset.id, asset]));
    for (const [index, scene] of project.analysis.scenes.entries()) {
      const request = imageRequest(project, scene, index, byId, selected, materials);
      if (request.inputs.length > 14) throw new Error('每镜关键帧与替换图片总数不得超过本工作台的 14 张参考图上限。');
      if (request.prompt.length > 32000) throw new Error(`第 ${index + 1} 镜生图提示词超过 32000 字，请精简复刻说明与分镜。`);
    }
    const audio = project.settings.audio ? selected.filter(asset => asset.kind === 'audio') : [];
    if (audio.length > 3) throw new Error('H3 最多接收 3 段参考音频。');
    if (audio.reduce((sum, asset) => sum + (asset.duration || 0), 0) > 15) throw new Error('H3 参考音频总时长不能超过 15 秒。');
    if (videoPrompt(project, audio.length).length > 10000) throw new Error('汇总后的视频提示词超过 H3 的 10000 字限制，请精简复刻说明与分镜。');
  }
  async generate(context) {
    if (context.operation) return stagedGenerate(this, context);
    const { project, assets, signal, onProgress, resume = {}, onCheckpoint = async () => {} } = context;
    this.validate(project, assets);
    const checkpoint = { imageTasks: { ...resume.imageTasks }, imageOutputs: { ...resume.imageOutputs }, imagePending: [...(resume.imagePending || [])], videoPending: Boolean(resume.videoPending), ...(resume.videoTaskId ? { videoTaskId: resume.videoTaskId } : {}) };
    if (checkpoint.imagePending.some(id => !checkpoint.imageTasks[id] && !checkpoint.imageOutputs[id]) || (checkpoint.videoPending && !checkpoint.videoTaskId)) throw new Error('上游提交结果尚未确认，不能安全恢复或再次提交；请核对供应商记录。');
    const saveCheckpoint = () => onCheckpoint(structuredClone(checkpoint));
    await onProgress(3, '检查真实生成参数与本地媒体工具');
    await this.media.ready(signal);
    const byId = new Map(assets.map(asset => [asset.id, asset]));
    const selected = project.assetIds.map(id => byId.get(id));
    const materials = materialReferences(selected);
    const scenes = project.analysis.scenes;
    const storyboard = []; const videoImages = []; const audioUrls = [];
    let generated;
    const videoProgress = async (value, stage) => onProgress(64 + (Number(value) || 0) * 0.27, `H3 视频生成中${stage ? ` · ${stage}` : ''}`);
    const audioCount = project.settings.audio ? selected.filter(asset => asset.kind === 'audio').length : 0;
    const prompt = videoPrompt(project, audioCount);
    if (checkpoint.videoTaskId) {
      for (const scene of scenes) {
        const saved = checkpoint.imageOutputs[scene.id];
        if (!saved || saved.taskId !== checkpoint.imageTasks[scene.id]) throw new Error('恢复任务缺少已确认的分镜图片记录；不会重新提交收费任务。');
        storyboard.push({ sceneId: scene.id, ...saved });
      }
      await onProgress(62, '继续查询已提交的 H3 任务，不重新提交');
      generated = await this.video.waitForTask({ taskId: checkpoint.videoTaskId, signal, onProgress: videoProgress });
    } else {
      const reference = await this.media.video(byId.get(project.referenceId), signal);
      const audioFiles = [];
      if (project.settings.audio) {
        for (const asset of selected.filter(asset => asset.kind === 'audio')) audioFiles.push({ asset, file: await this.media.audio(asset, signal) });
        if (audioFiles.reduce((sum, entry) => sum + entry.file.duration, 0) > 15) throw new Error('参考音频的实际总时长超过 H3 的 15 秒限制。');
      }
      // Validate and convert all image inputs before the first billed generation.
      const images = new Map();
      for (const id of new Set([...project.assetIds, ...project.analysis.scenes.map(scene => scene.frameId)].filter(Boolean))) {
        const asset = byId.get(id);
        if (asset.kind !== 'audio') images.set(id, await this.media.image(asset, signal));
      }
      await onProgress(8, '上传参考视频与图片素材');
      const referenceVideoUrl = await this.video.upload({ ...reference, signal });
      for (const entry of audioFiles) audioUrls.push(await this.video.upload({ ...entry.file, signal }));
      const uploaded = new Map();
      if (this.imageProvider === 'toapis') for (const [id, file] of images) uploaded.set(id, await this.image.upload({ ...file, signal }));
      for (let index = 0; index < scenes.length; index++) {
        const scene = scenes[index];
        const { prompt, inputs: unique } = imageRequest(project, scene, index, byId, selected, materials);
        const imageProgress = async (value, stage) => onProgress(10 + (index + (Number(value) || 0) / 100) * 48 / scenes.length, `分镜图片 ${index + 1}/${scenes.length}${stage ? ` · ${stage}` : ''}`);
        let image;
        if (checkpoint.imageOutputs[scene.id]) {
          image = await this.media.readImageOutput(checkpoint.imageOutputs[scene.id].imageUrl, signal);
        } else {
          let generated;
          if (checkpoint.imageTasks[scene.id]) {
            if (typeof this.image?.waitForTask !== 'function') throw new Error('原生图任务来自不同的平台，不能用当前平台恢复。');
            generated = await this.image.waitForTask({ taskId: checkpoint.imageTasks[scene.id], signal, onProgress: imageProgress });
          } else {
            generated = await this.mediaConcurrency.admit(async () => {
            checkpoint.imagePending.push(scene.id); await saveCheckpoint();
            try { return await this.image.generate({ prompt,
              ...(this.imageProvider === 'poryf' ? { referenceFiles: unique.map(asset => images.get(asset.id)) } : { referenceUrls: unique.map(asset => uploaded.get(asset.id)) }),
              ratio: project.settings.ratio, resolution: '2k', signal,
              onSubmitted: async taskId => { checkpoint.imageTasks[scene.id] = taskId; checkpoint.imagePending = checkpoint.imagePending.filter(id => id !== scene.id); await saveCheckpoint(); },
              onProgress: imageProgress }); }
            catch (error) { if (error.mediaRequestNotSent && !checkpoint.imageTasks[scene.id] && !checkpoint.imageOutputs[scene.id]) { checkpoint.imagePending = checkpoint.imagePending.filter(id => id !== scene.id); await saveCheckpoint(); } throw error; }
            }, { signal });
          }
          image = await saveGeneratedImage(this.media, generated, signal);
          checkpoint.imageOutputs[scene.id] = { ...(generated.taskId ? { taskId: generated.taskId } : {}), imageProvider: generated.imageProvider || this.imageProvider, imageModel: generated.imageModel || this.info().imageModel, ...(generated.upstreamTaskId ? { upstreamTaskId: generated.upstreamTaskId } : {}), prompt, imageUrl: image.url, start: scene.start, end: scene.end };
          checkpoint.imagePending = checkpoint.imagePending.filter(id => id !== scene.id);
          await saveCheckpoint();
        }
        await onProgress(10 + (index + 1) * 48 / scenes.length, `分镜图片 ${index + 1} 已保存：${image.url}`);
        videoImages.push(await this.video.upload({ bytes: image.bytes, mime: image.mime, name: image.name, signal }));
        storyboard.push({ sceneId: scene.id, ...checkpoint.imageOutputs[scene.id] });
      }
      const content = [ { type: 'text', text: prompt }, { type: 'video_url', video_url: { url: referenceVideoUrl }, role: 'reference_video' },
        ...videoImages.map(url => ({ type: 'image_url', image_url: { url }, role: 'reference_image' })),
        ...audioUrls.map(url => ({ type: 'audio_url', audio_url: { url }, role: 'reference_audio' })), ];
      await onProgress(62, '提交 H3 多模态视频生成任务');
      generated = await this.mediaConcurrency.admit(async () => {
      checkpoint.videoPending = true; await saveCheckpoint();
      try {
        return await this.video.generate({ content, resolution: project.settings.resolution, duration: project.settings.duration, ratio: project.settings.ratio, signal,
          onSubmitted: async taskId => { checkpoint.videoTaskId = taskId; checkpoint.videoPending = false; await saveCheckpoint(); }, onProgress: videoProgress });
      } catch (error) {
        if ((isExplicitMetasoSubmissionRejection(error) || error.mediaRequestNotSent) && !checkpoint.videoTaskId) {
          checkpoint.videoPending = false; await saveCheckpoint();
        }
        throw error;
      }
      }, { signal });
    }
    await onProgress(93, '下载并保存真实生成视频');
    let output = await this.media.download(generated.videoUrl, 'video', signal);
    await onProgress(96, project.settings.audio ? '按目标时长整理成片' : '按目标时长整理成片并移除音轨');
    output = await this.media.finalize(output, { duration: project.settings.duration, audio: project.settings.audio }, signal);
    signal.throwIfAborted();
    return { result: { videoUrl: output.url, mode: 'live', label: project.analysis.mode === 'live' ? '真实模型生成完成；分镜来自视频画面分析与人工确认。' : '真实模型生成完成；分镜内容由用户提供并确认。', prompt, completedAt: new Date().toISOString() },
      manifest: { schemaVersion: 2, mode: 'live', analysisMode: project.analysis.mode, providers: { image: [...new Set(storyboard.map(item => (item.imageProvider || this.imageProvider) === 'poryf' ? 'Poryf' : 'ToAPIs'))].join('+'), imageModel: [...new Set(storyboard.map(item => item.imageModel || this.info().imageModel))].join('+'), video: 'Metaso', videoModel: this.info().videoModel }, project, materials, storyboard, videoTaskId: generated.taskId, prompt, outputUrl: output.url,
        postProcessing: { maxDuration: project.settings.duration, audioRemoved: !project.settings.audio },
        cancellationNote: '取消会停止本地请求和等待；两家公开接口未提供远端取消，已提交的任务可能继续执行并计费。' } };
  }
}
