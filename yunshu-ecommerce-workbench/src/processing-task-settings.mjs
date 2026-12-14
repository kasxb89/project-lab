const common = ['resolution', 'ratio', 'fps', 'audio'];
const fieldsByTool = Object.freeze({
  editor: [...common, 'audioTracks'],
  quality: [...common, 'processingMethod', 'version', 'category', 'denoise', 'sharpen', 'interpolation', 'neuralFrameInterpolation'],
  erase: [...common, 'eraseCategory', 'processingMethod', 'regions', 'rectangles', 'removeSubtitles', 'subtitleRegion'],
  'face-privacy': [...common, 'autoDetectFaces', 'regions', 'rectangles', 'removeSubtitles'],
});

// Drafts share settings and can contain fields from older tool versions. Send
// only the current tool's contract; leave value validation to the server.
export function processingTaskSettings(tool, rawSettings = {}) {
  if (!Object.hasOwn(fieldsByTool, tool)) throw new TypeError('不支持的处理工具');
  if (!rawSettings || typeof rawSettings !== 'object' || Array.isArray(rawSettings)) throw new TypeError('媒体设置必须为对象');
  return Object.fromEntries(fieldsByTool[tool]
    .filter(key => Object.hasOwn(rawSettings, key) && rawSettings[key] !== undefined)
    .map(key => [key, rawSettings[key]]));
}
