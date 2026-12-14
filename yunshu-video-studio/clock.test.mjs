import {test} from 'node:test';
import assert from 'node:assert/strict';
import {processingTimelineDuration, startAudioPreviewClock} from './processing-audio-clock.mjs';

test('offset and speed affect audio-only duration', () => {
  assert.equal(processingTimelineDuration({clips:[], audioTracks:[{start:1,end:7,speed:2,offset:1}]}),4);
});
test('the clock stops at the chosen boundary', () => {
  let pos = 0, ended = false, next;
  startAudioPreviewClock({duration:1, position:()=>pos, isCurrent:()=>true,
    onTime:t=>pos=t, onEnded:()=>ended=true, now:()=>0, requestFrame:fn=>next=fn});
  next(500);
  assert.equal(pos, 0.5);
  next(1100);
  assert.equal(pos, 1);
  assert.ok(ended);
});
