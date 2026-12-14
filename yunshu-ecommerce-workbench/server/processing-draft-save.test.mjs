import test from 'node:test';
import assert from 'node:assert/strict';
import { createProcessingDraftSaver } from '../src/processing-draft-save.ts';

const body=(scope,end)=>({title:'处理草稿',data:{tool:'editor',scope,clips:[{id:'video',start:0,end}],playhead:end/2}});
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
function fixture(overrides={}) {
  const writes=[],changes=[],errors=[],timers=new Map();let nextTimer=0;
  const saver=createProcessingDraftSaver({
    create:async value=>{writes.push({method:'POST',value});return {id:'created-'+writes.length};},
    save:async(id,value)=>{writes.push({method:'PATCH',id,value});return {id};},
    later:callback=>{const id=++nextTimer;timers.set(id,callback);return id;},cancel:id=>timers.delete(id),
    onChange:(session,reason)=>changes.push({reason,recordId:session.recordId,version:session.version,savedVersion:session.savedVersion,value:structuredClone(session.value)}),
    onError:(_session,error)=>errors.push(error),...overrides,
  });
  const open=(scope,id)=>{const session=saver.open(scope,id);session.ready=true;return session;};
  return {saver,open,writes,changes,errors,timers,tick(){const pending=[...timers.values()];timers.clear();pending.forEach(callback=>callback());}};
}

test('处理草稿：700ms 内离开会立即保存最后编辑，取消原计时器且不重复创建',async()=>{
  const f=fixture(),session=f.open('/editor');
  f.saver.schedule(session,body('/editor',4));f.saver.schedule(session,body('/editor',7));
  assert.equal(f.writes.length,0);assert.equal(f.timers.size,1);
  await f.saver.flush(session);
  assert.equal(f.timers.size,0);assert.equal(f.writes.length,1);assert.equal(f.writes[0].value.data.clips[0].end,7);
  f.tick();await f.saver.flush(session);
  assert.equal(f.writes.length,1);assert.equal(session.recordId,'created-1');assert.equal(session.version,session.savedVersion);
});

test('处理草稿：排队快照不读取后来页面的内容，迟到响应不覆盖新页面 ID',async()=>{
  const started=deferred(),release=deferred(),writes=[];
  const f=fixture({create:async value=>{writes.push({method:'POST',value});started.resolve();await release.promise;return {id:'editor-record'};},save:async(id,value)=>{writes.push({method:'PATCH',id,value});return {id};}});
  const editor=f.open('/editor');f.saver.schedule(editor,body('/editor',4));const first=f.saver.flush(editor);await started.promise;
  const changed=body('/editor',8);f.saver.schedule(editor,changed);const leave=f.saver.flush(editor);changed.data.clips[0].end=99;
  const quality=f.open('/toolbox/video-quality-enhance','quality-record');f.saver.schedule(quality,body(quality.scope,12));const current=f.saver.flush(quality);
  release.resolve();await Promise.all([first,leave,current]);
  assert.deepEqual(writes.map(write=>[write.method,write.id||'',write.value.data.scope,write.value.data.clips[0].end]),[
    ['POST','','/editor',4],['PATCH','editor-record','/editor',8],['PATCH','quality-record','/toolbox/video-quality-enhance',12],
  ]);
  assert.equal(editor.recordId,'editor-record');assert.equal(quality.recordId,'quality-record');
});

test('处理草稿：同一页面切换草稿后，旧保存只回写自己的会话',async()=>{
  const started=deferred(),release=deferred(),writes=[];
  const f=fixture({save:async(id,value)=>{writes.push({id,value});if(id==='draft-a'){started.resolve();await release.promise;}return {id};}});
  const first=f.open('/editor','draft-a');f.saver.schedule(first,body('/editor',3));const old=f.saver.flush(first);await started.promise;
  const second=f.open('/editor','draft-b');f.saver.schedule(second,body('/editor',9));const latest=f.saver.flush(second);
  release.resolve();await Promise.all([old,latest]);
  assert.deepEqual(writes.map(item=>[item.id,item.value.data.clips[0].end]),[['draft-a',3],['draft-b',9]]);assert.equal(second.recordId,'draft-b');
});

test('处理草稿：失败保留最新快照，后续重试和其他页面保存均可继续',async()=>{
  let failing=true;const f=fixture({save:async(id)=>{if(failing&&id==='editor-record')throw new Error('离线');return {id};}}),editor=f.open('/editor','editor-record');
  f.saver.schedule(editor,body('/editor',6));f.tick();await assert.rejects(f.saver.idle(),/离线/);await Promise.resolve();
  assert.equal(f.errors.length,1);assert.equal(editor.savedVersion,0);assert.equal(editor.value.data.clips[0].end,6);
  const next=f.open('/toolbox/video-quality-enhance','quality-record');await f.saver.flush(next,body(next.scope,11));assert.equal(next.savedVersion,next.version);
  failing=false;await f.saver.flush(editor);assert.equal(editor.savedVersion,editor.version);
});

test('处理草稿：旧响应不会把保存期间的新编辑标成已保存，创建后更新复用 ID',async()=>{
  const started=deferred(),release=deferred(),writes=[];
  const f=fixture({create:async value=>{writes.push({method:'POST',value});started.resolve();await release.promise;return {id:'new-record'};},save:async(id,value)=>{writes.push({method:'PATCH',id,value});return {id};}}),session=f.open('/editor');
  const first=f.saver.flush(session,body('/editor',2));await started.promise;f.saver.schedule(session,body('/editor',5));release.resolve();await first;
  assert(session.savedVersion<session.version);assert.equal(session.recordId,'new-record');assert.equal(session.value.data.clips[0].end,5);
  const changed=f.changes.at(-1);assert.equal(changed.recordId,'new-record');assert(changed.savedVersion<changed.version);
  f.tick();await f.saver.idle();assert.equal(writes.length,2);assert.equal(writes[1].method,'PATCH');assert.equal(writes[1].id,'new-record');assert.equal(writes[1].value.data.clips[0].end,5);
});

test('处理草稿：未完成加载的页面不会误存旧页面残留内容',async()=>{
  const f=fixture(),session=f.saver.open('/toolbox/video-subtitle-erase');
  f.saver.schedule(session,body('/editor',6));await f.saver.flush(session,body('/editor',6));
  assert.equal(f.timers.size,0);assert.equal(f.writes.length,0);assert.equal(session.value,undefined);
});

test('处理草稿：卸载后立即重进同一路径，等待旧保存再加载以免重复创建',async()=>{
  const started=deferred(),release=deferred();let record;
  const before=fixture({create:async value=>{started.resolve();await release.promise;record={id:'restored-record',value};return record;}}),session=before.open('/editor');
  const leaving=before.saver.flush(session,body('/editor',7));await started.promise;
  const after=fixture();let loaded=false;
  const reenter=after.saver.idle('/editor').then(()=>{loaded=true;return record;});await Promise.resolve();assert.equal(loaded,false);
  release.resolve();await leaving;const restored=await reenter;
  assert.equal(restored.id,'restored-record');const reopened=after.open('/editor',restored.id);await after.saver.flush(reopened,body('/editor',9));
  assert.equal(after.writes[0].method,'PATCH');assert.equal(after.writes[0].id,'restored-record');
});
