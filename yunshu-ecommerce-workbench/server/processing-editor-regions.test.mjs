import test from 'node:test';
import assert from 'node:assert/strict';
import {editorRegionSelectionAfterRestore,transitionEditorRegions,editorRegionsMatchClip} from '../src/processing-editor-regions.mjs';
const a={uid:'clip-a',id:'source-a'},b={uid:'clip-b',id:'source-b'};
const custom=[{id:'region-custom',unit:'normalized',x:.3,y:.2,width:.15,height:.12}];
const draft=()=>({clips:[a,b],audioTracks:[],regions:structuredClone(custom),editorRegionBinding:{clipUid:a.uid,sourceId:a.id},editorRegionTab:'watermark',editorRegions:{watermark:structuredClone(custom)}});
const select=(value,clip,mode)=>({...value,...transitionEditorRegions(value,clip,mode,()=> 'default-region')});

test('编辑框选：A → 取消选择 → A不会清空区域，播放头不参与素材绑定',()=>{
 const original=draft();
 assert.equal(transitionEditorRegions(original,undefined,'watermark'),null);
 const reselected=select(original,a,'watermark');
 assert.deepEqual(reselected.regions,custom);
 assert.equal(editorRegionsMatchClip(reselected,a),true);
 assert.equal(editorRegionsMatchClip(reselected,b),false);
});

test('编辑框选：JSON保存重载后首次选择原片段、切换检查器，仍恢复水印/字幕各自区域',()=>{
 const saved=JSON.parse(JSON.stringify(draft()));
 const first=select(saved,a,undefined);
 assert.deepEqual(first.regions,custom);
 const subtitle=select(first,a,'subtitle');
 assert.equal(subtitle.regions.length,1);assert.equal(subtitle.regions[0].y,.78);
 const watermark=select(subtitle,a,'watermark');
 assert.deepEqual(watermark.regions,custom);
 assert.equal(watermark.editorRegions.subtitle[0].y,.78);
});

test('编辑框选：undo/redo历史快照恢复绑定对应选择，空选择不损坏恢复的区域',()=>{
 const before=draft();
 const after={...structuredClone(before),regions:[{...custom[0],x:.6}]};
 const past=[structuredClone(before)],future=[];
 let current=after,selected=a.uid;
 const history=(from,to)=>{to.push(structuredClone(current));current=from.pop();selected=editorRegionSelectionAfterRestore(current,selected);current=select(current,current.clips.find(clip=>clip.uid===selected),'watermark');};
 history(past,future);assert.equal(selected,a.uid);assert.deepEqual(current.regions,custom);
 history(future,past);assert.equal(selected,a.uid);assert.equal(current.regions[0].x,.6);
 const unselected=select(current,undefined,'watermark');assert.equal(unselected.regions[0].x,.6);
});

test('编辑框选：切换实际片段或同uid换源会重建区域，旧源区域不能提交到新源',()=>{
 const value=draft(),other=select(value,b,'watermark');
 assert.deepEqual(other.editorRegionBinding,{clipUid:b.uid,sourceId:b.id});
 assert.equal(other.regions[0].x,.78);assert.equal(other.regions[0].y,.04);
 assert.equal(editorRegionsMatchClip(other,a),false);
 const replaced=select(value,{...a,id:'processed-source'},'subtitle');
 assert.equal(replaced.editorRegionBinding.sourceId,'processed-source');assert.equal(replaced.regions[0].y,.78);
});

test('编辑框选：旧单片段草稿迁移绑定时保留已保存自定义区域',()=>{
 const legacy={clips:[a],audioTracks:[],regions:structuredClone(custom),editorRegions:{watermark:[{...custom[0],x:.78}]}};
 const migrated=select(legacy,a,'watermark');
 assert.deepEqual(migrated.regions,custom);assert.deepEqual(migrated.editorRegionBinding,{clipUid:a.uid,sourceId:a.id});
});
