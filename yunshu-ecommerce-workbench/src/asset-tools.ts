import type { Asset } from '../shared/types';

export const toolOptions = [
  ['image','AI 图片'],['image-set','商详套图'],['video','AI 视频'],['clone','视频复刻'],
  ['quality','画质增强'],['erase','水印 / 字幕擦除'],['editor','剪辑导出'],
  ['frames','抽帧 / 分镜拼图'],['extract-audio','音轨提取'],['action-reference','动作参考'],
  ['face-privacy','人脸隐私保护'],['speech','角色配音'],['voice-convert','换音色'],
] as const;

export function assetTool(asset: Asset): string {
  const tool=asset.processing?.tool||asset.tool||'';
  return tool === 'suite' ? 'image-set' : tool;
}

export function assetSource(asset: Asset): 'local' | 'generated' | 'upload' {
  if (asset.processing?.method.includes('local')) return 'local';
  return asset.source === 'generated' ? 'generated' : 'upload';
}
