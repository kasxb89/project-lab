import { setTimeout as delay } from 'node:timers/promises';
import { MediaFiles } from './media-files.mjs';
import { stageValidate } from './staged-generation.mjs';
import { stagedMock } from './staged-mock.mjs';

/**
 * Adapter contract: analyze/generate({ project, assets, signal, onProgress }).
 * Assets are a frozen array of metadata. Progress must be awaited before work continues.
 * No vendor-specific request formats belong in the HTTP or job orchestration layer.
 */
export class MockProvider {
  constructor({ stepMs = 1100, dataDir, mediaFiles } = {}) { this.stepMs = stepMs; this.dataDir = dataDir; this.media = mediaFiles || (dataDir ? new MediaFiles({ dataDir }) : undefined); }
  info() {
    return { mode: 'mock', imageModel: 'image-2', videoModel: 'minimax-h3', configured: false, stagedLimits: { maxDuration: 60, maxReferenceDuration: 120, maxScenes: 60, maxSceneDuration: 15, highResolutionMaxSceneDuration: 15 } };
  }
  stageValidate(project, assets, operation) { return stageValidate(this, project, assets, operation); }
  async step(signal, onProgress, progress, message) {
    await delay(this.stepMs, undefined, { signal });
    await onProgress(progress, message);
  }
  async analyze({ project, assets, signal, onProgress }) {
    const reference = assets.find(asset => asset.id === project.referenceId);
    await this.step(signal, onProgress, 18, '读取参考视频与关键帧信息（模拟）');
    await this.step(signal, onProgress, 42, '构建示例镜头结构（未识别视频内容）');
    const frames = project.frameIds.map(id => assets.find(asset => asset.id === id));
    const count = frames.length || 6;
    const duration = project.settings.duration;
    const titles = ['开场钩子', '场景与需求', '产品展示', '细节与使用', '卖点强化', '行动引导'];
    const scenes = Array.from({ length: count }, (_, index) => {
      const title = titles[Math.min(titles.length - 1, Math.floor(index * titles.length / count))];
      return {
        id: crypto.randomUUID(), start: Number((index * duration / count).toFixed(3)),
        end: index === count - 1 ? duration : Number(((index + 1) * duration / count).toFixed(3)),
        title, description: `示例分镜 ${index + 1}：请根据参考视频填写实际画面与动作。`,
        dialogue: '', camera: project.options.preserveCamera ? '参考原视频镜头；请人工确认' : '请填写镜头景别与运动',
        replacementPrompt: `保留本镜头的构图与动作意图，使用所选商品、人物和背景。${project.instruction ? `补充要求：${project.instruction}` : ''}`,
        ...(frames[index] ? { frameId: frames[index].id } : {}),
      };
    });
    await this.step(signal, onProgress, 72, '组装可编辑示例分镜与改写提示词（模拟）');
    await this.step(signal, onProgress, 95, '准备人工确认工作区');
    return {
      mode: 'mock', summary: `流程演示：已按 ${duration} 秒目标时长建立 ${count} 个示例分镜。没有分析真实视频画面或声音，请人工编辑。`,
      scenes,
      notes: [
        '当前是模拟适配器，示例脚本与镜头描述不来自 AI 内容识别。',
        reference.duration ? `参考视频登记时长 ${reference.duration} 秒；分镜时间轴使用目标时长 ${duration} 秒。` : '参考视频没有登记时长；分镜按目标时长分配。',
        frames.length ? `已绑定 ${frames.length} 张关键帧，仅使用上传元数据，不执行图像理解。` : '未上传关键帧；已创建 6 个可编辑示例分镜。',
      ],
    };
  }
  async generate(context) {
    if (context.operation) return stagedMock(this, context);
    const { project, assets, signal, onProgress } = context;
    await this.step(signal, onProgress, 12, '锁定本次任务素材与分镜快照');
    await this.step(signal, onProgress, 28, '汇总镜头、对白与替换要求（模拟）');
    const storyboard = project.analysis.scenes.map(scene => ({
      sceneId: scene.id, start: scene.start, end: scene.end,
      prompt: scene.replacementPrompt, frameUrl: assets.find(asset => asset.id === scene.frameId)?.url || null,
      mode: 'mock', label: '待接入生图接口；此处仅记录关键帧引用和提示词',
    }));
    await this.step(signal, onProgress, 46, '记录分镜生图请求（未调用模型）');
    await this.step(signal, onProgress, 66, '记录参考视频与多素材生视频请求（未调用模型）');
    const assetById = new Map(assets.map(asset => [asset.id, asset]));
    const roleLabels = { image: '图片', product: '商品', person: '人物', background: '背景', audio: '音频' };
    const roleCounts = {};
    const materialReferences = project.assetIds.map(id => {
      const asset = assetById.get(id);
      roleCounts[asset.kind] = (roleCounts[asset.kind] || 0) + 1;
      return `@${roleLabels[asset.kind]}${roleCounts[asset.kind]}「${asset.name}」(${asset.id})`;
    });
    const prompt = [
      `项目：${project.title}`,
      `目标：${project.settings.duration} 秒，${project.settings.ratio}，${project.settings.resolution}。`,
      `模型：图片 ${project.settings.imageModel}；视频 ${project.settings.videoModel}。`,
      `参考视频：${assets.find(asset => asset.id === project.referenceId).name}`,
      `替换素材：${materialReferences.join('；') || '未指定'}`,
      `复刻选项：${JSON.stringify(project.options)}`, project.instruction,
      ...project.analysis.scenes.map(scene => `${scene.start}–${scene.end} 秒｜${scene.title}｜${scene.description}\n镜头：${scene.camera}\n对白：${scene.dialogue}\n替换：${scene.replacementPrompt}`),
    ].filter(Boolean).join('\n\n');
    await this.step(signal, onProgress, 84, '准备结果清单与参考视频回放（模拟）');
    await this.step(signal, onProgress, 95, '保存流程演示结果');
    return {
      result: {
        videoUrl: assets.find(asset => asset.id === project.referenceId).url, mode: 'mock',
        label: '模拟流程已完成：当前播放的是原参考视频，未生成或替换任何画面及声音。',
        prompt, completedAt: new Date().toISOString(),
      },
      manifest: {
        schemaVersion: 1, mode: 'mock', label: '流程演示清单；没有真实模型输出',
        project, assets, storyboard, prompt,
      },
    };
  }
}
