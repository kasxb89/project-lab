import test from 'node:test';
import assert from 'node:assert/strict';
import { processingInputIssue as issue, processingInputLimitsHint as hint } from '../src/processing-tool-inputs.mjs';

const hd = { width: 1920, height: 1080, duration: 10, fps: 24 };
const ai = { processingMethod: 'ai', fps: 'original', resolution: '1080p', ratio: 'original' };
const info = { toolLimits: { quality: { maxSourcePixels: 1920 * 1080, maxOutputPixels: 3840 * 2160, maxDuration: 300, maxFrames: 18000 }, erase: { maxSourcePixels: 2560 * 1440, maxOutputPixels: 3840 * 2160, maxDuration: 300, maxFrames: 18000, maxTotalSourcePixels: 1920 * 1080 * 18000 } } };

test('专业增强和2K擦除使用各自目录限制，基础处理不借用AI限制', () => {
  const twoK = { width: 2560, height: 1440, duration: 2, fps: 24 };
  assert.match(issue('quality', twoK, ai, info), /源画面/);
  assert.equal(issue('erase', twoK, ai, info), null);
  assert.equal(issue('quality', twoK, { ...ai, processingMethod: 'basic' }, info), null);
  assert.match(issue('quality', twoK, { ...ai, processingMethod: 'basic', version: 'professional' }, info), /源画面/);
  assert.equal(issue('quality', hd, { ...ai, resolution: '4K' }, info), null);
  assert.match(hint('quality', info), /1920×1080/);
});
test('时长、实际源帧率、总帧数与2K总像素预算均能提前拦截', () => {
  assert.match(issue('quality', { ...hd, duration: 301 }, ai, info), /裁剪/);
  assert.match(issue('quality', { ...hd, fps: 121 }, ai, info), /源帧率/);
  assert.match(issue('quality', { ...hd, duration: 300, fps: 120 }, ai, info), /总帧数/);
  assert.match(issue('erase', { width: 2560, height: 1440, duration: 300, fps: 60 }, ai, info), /预算/);
  assert.match(issue('quality', hd, ai, { toolLimits: { quality: { maxDuration: 5 } } }), /裁剪/);
});
test('未知fps不猜帧数，短裁剪按派生素材时长检查，超宽4K不创建注定超限输出', () => {
  assert.equal(issue('quality', { width: 1920, height: 1080, duration: 2 }, ai, info), null);
  assert.match(issue('quality', hd, { ...ai, resolution: '4K', ratio: '21:9' }, info), /输出像素/);
  assert.equal(issue('quality', { ...hd, duration: 1.5 }, ai, info), null);
  assert.equal(issue('editor', hd, ai, info), null);
});
test('RIFE限制独立于专业增强，按实际源帧数和目标帧率验证', () => {
  const source = { width: 1280, height: 720, duration: 10, fps: 30 };
  const settings = { ...ai, neuralFrameInterpolation: true, fps: 60 };
  assert.match(issue('quality', source, settings, info), /未安装/);
  const ready = { ...info, neuralFrameInterpolation: true };
  assert.equal(issue('quality', source, settings, ready), null);
  assert.match(issue('quality', { ...source, duration: 11 }, settings, ready), /300源帧/);
  assert.match(issue('quality', source, { ...settings, fps: 30 }, ready), /高于源/);
});
