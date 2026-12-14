import test from 'node:test';
import assert from 'node:assert/strict';
import { createYcapiCatalog } from '../server/ycapi-catalog.mjs';
import { stagedVideoTargetDurationRange, validStagedVideoTargetDuration, videoTargetDurationRange, validVideoTargetDuration, videoModelMaxTargetDuration, videoDurationHint } from './video-duration-limits.mjs';

test('YCAPI H3 exposes an independent full integer target range while retaining discrete upstream durations', () => {
  const h3 = createYcapiCatalog().get('ycapi-minimax-h3');
  assert.deepEqual(stagedVideoTargetDurationRange(h3), { min: 4, max: 240 });
  assert.deepEqual(videoTargetDurationRange(h3.capabilities), { min: 4, max: 240 });
  assert.equal(Math.max(...h3.capabilities.durations), 15);
  for (const target of [4, 15, 16, 61, 239, 240]) { assert.equal(validVideoTargetDuration(target, h3.capabilities), true); assert.equal(validStagedVideoTargetDuration(target, h3), true); }
  for (const target of [3, 241, 4.5, NaN, '240']) assert.equal(validStagedVideoTargetDuration(target, h3), false);
  assert.equal(videoModelMaxTargetDuration(h3), 240); assert.equal(videoModelMaxTargetDuration('ycapi-minimax-h3'), 240);
  assert.match(videoDurationHint(h3, '2K'), /单次上限 15 秒/); assert.match(videoDurationHint(h3, '2K'), /最多 16 段/);
});

test('ordinary models retain their own exact duration enums and never acquire H3 staging', () => {
  const model = createYcapiCatalog().get('ycapi-sora-2-official');
  assert.equal(stagedVideoTargetDurationRange(model), undefined);
  const allowed = model.capabilities.durations;
  for (let duration = 1; duration <= 240; duration++) assert.equal(validVideoTargetDuration(duration, model.capabilities), allowed.includes(duration));
  assert.equal(videoModelMaxTargetDuration(model), Math.max(...allowed));
  assert.equal(videoDurationHint(model, ''), '');
});
