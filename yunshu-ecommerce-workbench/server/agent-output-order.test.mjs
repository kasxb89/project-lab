import test from 'node:test';
import assert from 'node:assert/strict';
import {sortAgentMediaOutputs} from '../src/agent-output-state.mjs';
import {completedAgentMedia} from '../src/agent-tool-view.mjs';

const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const asset=(n,date)=>({id:id(n),mime:'image/png',name:n+'.png',url:'/api/assets/'+id(n)+'/file',createdAt:date});
test('branched edits from newest-first task API keep actual newest output first',()=>{
 const source=asset(1,'2026-10-27T08:00:00Z'),older={...asset(2,'2026-10-27T09:00:00Z'),taskId:id(20)},newer={...asset(3,'2026-10-27T10:00:00Z'),taskId:id(30)};
 const session={id:id(10),runs:[{steps:[{task:{id:id(11),status:'succeeded',mode:'live',outputs:[source]}}]}]};
 const edits=[newer,older].map(output=>({id:output.taskId,tool:'image',status:'succeeded',mode:'live',assetIds:[source.id],outputs:[output],metadata:{regionEdit:{sessionId:session.id,sourceId:source.id,wholeImage:true,composited:false}}}));
 const outputs=completedAgentMedia(session,[source,older,newer],edits);
 assert.deepEqual(sortAgentMediaOutputs(outputs).map(item=>item.id),[newer.id,older.id,source.id]);
 assert.deepEqual(outputs.map(item=>item.id),[source.id,newer.id,older.id]);
});
test('equal and missing legacy timestamps retain stable reverse arrival order without mutation',()=>{
 const items=[asset(1,'bad'),asset(2,undefined),asset(3,'2026-10-27T10:00:00Z'),asset(4,'2026-10-27T10:00:00Z')],before=[...items];
 assert.deepEqual(sortAgentMediaOutputs(items).map(item=>item.id),[id(4),id(3),id(2),id(1)]);
 assert.deepEqual(items,before);
});
