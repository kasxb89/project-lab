import test from 'node:test';
import assert from 'node:assert/strict';
import {createCreationDraftSaver} from '../src/creation-draft-save.mjs';

const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};};
function fixture(overrides={}){
 const values=new Map(),writes=[];
 const storage={getItem:key=>values.get(key)||null,setItem:(key,value)=>values.set(key,value)};
 const saver=createCreationDraftSaver({storage,create:async body=>{writes.push({method:'POST',body});return{id:'new-draft',data:body.data};},save:async(id,body)=>{writes.push({method:'PATCH',id,body});return{id,data:body.data};},...overrides});
 return{storage,saver,writes,values};
}
const scope='workspace.synthetic-owner.creation.draft.video';
const data=prompt=>({tool:'video',prompt,selected:['product'],assetRoles:{product:'product'},settings:{duration:15}});

test('save requests own frozen snapshots; a late create receipt persists the latest staged input and new ID',async()=>{
 const pending=deferred(),started=deferred(),sent=[];
 const f=fixture({create:async body=>{sent.push(body);started.resolve();await pending.promise;return{id:'created-video',data:body.data};}});
 const original=data('first'),session=f.saver.open(scope,{data:original});
 const first=f.saver.flush(session,{title:'video',data:original});await started.promise;
 original.prompt='mutated caller';original.selected.length=0;
 const latest=data('latest');latest.selected=['person'];f.saver.stage(session,latest);latest.prompt='mutated staged caller';
 pending.resolve();await first;
 assert.equal(sent[0].data.prompt,'first');assert.deepEqual(sent[0].data.selected,['product']);
 const cached=f.saver.read(scope);assert.equal(cached.id,'created-video');assert.equal(cached.data.prompt,'latest');assert.deepEqual(cached.data.selected,['person']);assert.equal(cached.dirty,true);
 await f.saver.flush(session,{title:'video',data:cached.data});assert.equal(f.writes[0].id,'created-video');assert.equal(f.saver.read(scope).dirty,false);
});

test('a completed identical snapshot is not posted again and does not fabricate a partial record DTO',async()=>{
 const f=fixture(),session=f.saver.open(scope,{data:data('saved')});
 await f.saver.flush(session,{title:'video',data:data('saved')});
 assert.equal(await f.saver.flush(session,{title:'video',data:data('saved')}),undefined);
 assert.equal(f.writes.length,1);assert.equal(f.saver.read(scope).dirty,false);
 const after=createCreationDraftSaver({storage:f.storage,create:async()=>assert.fail('cannot create a saved draft again'),save:async()=>assert.fail('cannot patch an unchanged draft')});
 const restored=after.open(scope,{id:'new-draft',data:after.read(scope,'new-draft').data});
 await after.flush(restored,{title:'video',data:restored.data});assert.equal(restored.id,'new-draft');
});

test('legacy caches preserve matching draft input and upgrade to a tagged session without another create',async()=>{
 const f=fixture();f.storage.setItem(scope,JSON.stringify({id:'legacy-draft',data:data('unsaved legacy input')}));
 assert.equal(f.saver.read(scope,'another-draft'),undefined);
 const cached=f.saver.read(scope,'legacy-draft');assert.equal(cached.dirty,true);
 const session=f.saver.open(scope,{id:cached.id,data:cached.data});
 await f.saver.flush(session,{title:'video',data:session.data});
 assert.equal(f.writes.length,1);assert.equal(f.writes[0].method,'PATCH');assert.equal(f.writes[0].id,'legacy-draft');assert.equal(f.saver.read(scope).sessionId,session.sessionId);
});

test('storage failure retains the in-memory draft and reports failed staging without sending an unsafely lost snapshot',async()=>{
 const values=new Map(),storage={getItem:key=>values.get(key)||null,setItem:()=>{throw Error('synthetic quota');}};
 let posts=0;
 const saver=createCreationDraftSaver({storage,create:async()=>{posts++;return{id:'saved'};},save:async()=>assert.fail('No prior server draft')});
 const session=saver.open(scope,{data:data('kept in memory')});
 assert.throws(()=>saver.stage(session,data('latest in memory')),/synthetic quota/);
 assert.equal(saver.read(scope).data.prompt,'latest in memory');assert.equal(posts,0);
 await assert.rejects(saver.flush(session,{title:'video',data:session.data}),/synthetic quota/);assert.equal(posts,0);
 storage.setItem=(key,value)=>values.set(key,value);
 await saver.flush(session,{title:'video',data:session.data});assert.equal(posts,1);assert.equal(saver.read(scope).id,'saved');
});

test('a cached tag with a different record identity cannot attach that record to an existing session',()=>{
 const f=fixture(),session=f.saver.open(scope,{id:'first-draft',data:data('first')});
 f.storage.setItem(scope,JSON.stringify({id:'second-draft',sessionId:session.sessionId,data:data('second'),dirty:true}));
 const cached=f.saver.read(scope,'second-draft');assert.equal(cached.id,'second-draft');assert.equal(cached.sessionId,undefined);
 const second=f.saver.open(scope,{id:'second-draft',data:cached.data});assert.notEqual(second.sessionId,session.sessionId);assert.equal(second.id,'second-draft');assert.equal(session.id,'first-draft');
});
