import test from 'node:test'
import assert from 'node:assert/strict'
import {buildAnimaticCues} from '../src/animatic-cues.js'
import {lesson} from '../src/lesson.js'

test('sample captions stay inside the chapter boundaries', () => {
  const {cues, chapters} = buildAnimaticCues(lesson)
  assert.equal(chapters.length, 6)
  assert.ok(cues.length >= chapters.length)
  for (const [i, cue] of cues.entries()) {
    assert.ok(cue.start < cue.end)
    assert.ok(!i || cues[i-1].end <= cue.start)
    assert.ok(chapters.some(ch => ch.start <= cue.start && ch.end >= cue.end))
  }
})

test('overlapping windows are rejected', () => {
  assert.throws(() => buildAnimaticCues({duration:5, demo_scenes:[
    {start:1,end:3,text:"a"}, {start:2,end:4,text:"b"}
  ]}), RangeError)
})
