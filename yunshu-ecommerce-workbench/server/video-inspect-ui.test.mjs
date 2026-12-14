import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
const source = await readFile(new URL('../src/ProcessingWorkspace.tsx', import.meta.url), 'utf8');
const effect = source.match(/useEffect\(\(\)=>\{\n    const session=draftSession\.current,id=source\?\.id;[\s\S]*?\},\[isEditor,path,source\?\.id,draftSession\.current\?\.token\]\);/)[0];
const runEffect = new Function('isEditor', 'path', 'source', 'draftSession', 'mounted', 'draftRef', 'api', 'setAssets', 'setNotice', effect.replace('useEffect(()=>{', 'return (()=>{').replace(/\},\[isEditor,path,source\?\.id,draftSession\.current\?\.token\]\);$/, '})();'));
const descriptionSource = source.match(/function sourceDescription\(asset:Asset\) \{[\s\S]*?\n\}/)[0];
const description = new Function('formatBytes', ts.transpileModule(descriptionSource, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText + ';return sourceDescription;')(size => size + ' bytes');
const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture() {
  let resolve, reject, signal, items = [{ id: 'source', mime: 'video/mp4', name: 'old' }], notices = [];
  const pending = new Promise((done, fail) => { resolve = done; reject = fail; }), session = { ready: true, scope: '/quality', token: 'one' };
  const draftSession = { current: session }, mounted = { current: true }, draftRef = { current: { sourceId: 'source' } };
  const api = { inspectVideoAsset: (id, inputSignal) => { assert.equal(id, 'source'); signal = inputSignal; return pending; } };
  const start = (patch = {}) => runEffect(patch.isEditor || false, '/quality', patch.source || items[0], draftSession, mounted, draftRef, api, change => { items = change(items); }, value => notices.push(value));
  return { start, resolve, reject, session, draftSession, mounted, draftRef, get signal() { return signal; }, get items() { return items; }, notices };
}
test('processing source metadata displays only supplied finite positive FPS without guessing a default', () => {
  const base = { duration: 1.001, width: 128, height: 96, size: 20 };
  assert(description({ ...base, fps: 30000 / 1001 }).includes('29.97fps'));
  for (const fps of [undefined, NaN, Infinity, 0, -1]) assert(!description({ ...base, fps }).includes('fps'));
});
test('source metadata effect accepts the current response and preserves playback on probe failure', async () => {
  const env = fixture(), cleanup = env.start(); assert.equal(env.signal.aborted, false);
  env.resolve({ id: 'source', fps: 30000 / 1001 }); await tick(); assert(Math.abs(env.items[0].fps - 30000 / 1001) < .000001); assert.equal(env.items[0].name, 'old'); cleanup(); assert.equal(env.signal.aborted, true);
  const failed = fixture(), leave = failed.start(); failed.reject(new Error('probe unavailable')); await tick(); assert.equal(failed.items[0].fps, undefined); assert.deepEqual(failed.notices, ['视频信息暂不可用，仍可播放和处理']); leave();
});
test('source metadata effect aborts on cleanup and ignores late source, draft-session, scope and unmount replies', async () => {
  for (const change of [env => { env.draftRef.current.sourceId = 'next'; }, env => { env.draftSession.current = { ...env.session, token: 'two' }; }, env => { env.session.scope = '/erase'; }, env => { env.mounted.current = false; }, (_env, cleanup) => cleanup()]) {
    const env = fixture(), cleanup = env.start(); change(env, cleanup); env.resolve({ id: 'source', fps: 29.97 }); await tick(); assert.equal(env.items[0].fps, undefined); assert.deepEqual(env.notices, []); cleanup();
  }
  const env = fixture(); env.start(); env.resolve({ id: 'foreign', fps: 29.97 }); await tick(); assert.equal(env.items[0].fps, undefined);
  const known = fixture(); assert.equal(known.start({ source: { id: 'source', mime: 'video/mp4', fps: 24 } }), undefined); assert.equal(known.signal, undefined);
});
