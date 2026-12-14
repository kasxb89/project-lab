const test=require('node:test');const assert=require('node:assert/strict');const path=require('node:path');
const build=process.env.YUNSHU_MINIPROGRAM_BUILD_DIR;if(!build)throw new Error('Use miniprogram/scripts/check.mjs');
const {CanvasTransferStore}=require(path.join(build,'lib/canvas-transfer.js'));
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const memory=()=>{const data=new Map();return{getStorageSync:k=>data.get(k),setStorageSync:(k,v)=>data.set(k,v),removeStorageSync:k=>data.delete(k)};};
const input={tool:'quality',prompt:'',assetIds:[id(1)],settings:{processingMethod:'basic',resolution:'1080p'}};
test('画布处理转交只保存配置，按owner/base/nonce隔离并等待用户明确回填',()=>{
 const cache=memory(),store=new CanvasTransferStore(cache,'https://a.example'),other=new CanvasTransferStore(cache,'https://b.example');
 const transfer=store.prepare('user_a',id(2),'node-1','source-v1',input);
 assert.equal(store.read('user_b',id(2),'node-1'),undefined);assert.equal(other.read('user_a',id(2),'node-1'),undefined);
 assert.equal(store.result('user_a',id(2),'node-1',transfer.nonce,'source-v1'),undefined);
 store.complete('user_a',id(2),'node-1',transfer.nonce,id(3),input);
 assert.equal(store.result('user_a',id(2),'node-1',transfer.nonce,'source-v1').taskId,id(3));
 assert.ok(store.read('user_a',id(2),'node-1')); // Receipt stays until the canvas has durably saved the new node.
 store.clear('user_a',id(2),'node-1',transfer.nonce);assert.equal(store.read('user_a',id(2),'node-1'),undefined);
});
test('较新画布配置和编辑后的节点拒绝旧处理回执，不会覆盖新节点',()=>{
 const store=new CanvasTransferStore(memory(),'https://a.example');const old=store.prepare('user_a',id(2),'node-1','v1',input);
 const fresh=store.prepare('user_a',id(2),'node-1','v2',input);
 assert.throws(()=>store.complete('user_a',id(2),'node-1',old.nonce,id(3),input),/较新/);
 store.complete('user_a',id(2),'node-1',fresh.nonce,id(4),input);
 assert.throws(()=>store.result('user_a',id(2),'node-1',fresh.nonce,'edited-after-navigation'),/已编辑/);
 assert.equal(store.read('user_a',id(2),'node-1').result.taskId,id(4));
 assert.throws(()=>store.complete('user_a',id(2),'node-1',fresh.nonce,id(5),{...input,tool:'erase'}),/不匹配/);
});
