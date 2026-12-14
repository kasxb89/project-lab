import test from 'node:test';
import assert from 'node:assert/strict';
import { aiMediaInfo, mediaAiLimits } from './providers/ai-media.mjs';

test('仅擦除支持2K源画面，画质增强和全局时长/帧/输出像素边界保留', () => {
  const quality = mediaAiLimits('quality'), erase = mediaAiLimits('erase');
  assert.equal(quality.maxSourcePixels, 1920 * 1080);
  assert.equal(erase.maxSourcePixels, 2560 * 1440);
  for (const limits of [quality, erase]) {
    assert.equal(limits.maxDuration, 300);
    assert.equal(limits.maxFrames, 18000);
    assert.equal(limits.maxOutputPixels, 3840 * 2160);
    assert.equal(limits.maxBytes, 200 * 1024 * 1024);
    assert.equal(limits.maxTotalSourcePixels, 1920 * 1080 * 18000);
  }
  const info = aiMediaInfo({ modelDir: '/nonexistent/media-model-directory' });
  assert.equal(info.limits.maxSourcePixels, 1920 * 1080);
  assert.deepEqual(info.toolLimits, { quality, erase });
});

test('更低配置仍约束两种工具，擦除单独上限不能无限扩大总预算', () => {
  const config = { maxSourcePixels: 1280 * 720, maxFrames: 900, maxDuration: 30 };
  assert.equal(mediaAiLimits('quality', config).maxSourcePixels, 1280 * 720);
  assert.equal(mediaAiLimits('erase', config).maxSourcePixels, 1280 * 720);
  const erase = mediaAiLimits('erase', { ...config, eraseMaxSourcePixels: 2560 * 1440 });
  assert.equal(erase.maxSourcePixels, 2560 * 1440);
  assert.equal(erase.maxTotalSourcePixels, 1280 * 720 * 900);
  assert.equal(erase.maxFrames, 900);
  assert.equal(erase.maxDuration, 30);
  for (const value of [Infinity, 0, -1, 1000000000000, 2560.5 * 1440]) {
    assert.equal(mediaAiLimits('erase', { eraseMaxSourcePixels: value }).maxSourcePixels, 2560 * 1440);
  }
});
