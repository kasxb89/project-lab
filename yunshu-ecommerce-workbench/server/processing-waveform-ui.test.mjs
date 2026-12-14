import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import React from 'react';
import ts from 'typescript';
import {processingPlaybackUrl} from '../src/processing-media-source.mjs';
const source=await readFile(new URL('../src/TimelineWaveform.tsx',import.meta.url),'utf8');
const ast=ts.createSourceFile('TimelineWaveform.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const component=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='TimelineWaveform');
const make=context=>new Function(...Object.keys(context),ts.transpileModule('return ('+component.getText(ast).replace('export ','')+');',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText)(...Object.values(context));
const id='85168d72-9e27-44a6-a2f8-18ca56dea667',asset={id,url:'/api/assets/'+id+'/file',mime:'audio/wav',size:64044,duration:2};
const deferred=()=>{let resolve;const promise=new Promise(done=>resolve=done);return{resolve,promise};};
const settle=()=>new Promise(resolve=>setImmediate(resolve));
function fixture({state={key:''},load=()=>Promise.resolve({peaks:[.1,.5,1],duration:2})}={}){
 const values=[],effects=[],cache=new Map();
 const component=make({React,processingPlaybackUrl,AbortController,Number,cache,decodeOwnedAudio:load,useState:()=>[state,value=>values.push(value)],useEffect:effect=>effects.push(effect)});
 return{component,values,effects,cache};
}
test('波形读取绑定素材身份并在取消后不把旧素材峰值写回新图层',async()=>{
 const pending=deferred(),f=fixture({load:(_asset,signal)=>{assert.equal(signal.aborted,false);return pending.promise;}});
 f.component({asset,start:0,end:2});const cleanup=f.effects[0]();assert.equal(f.values.length,1);cleanup();pending.resolve({peaks:[1,.1],duration:2});await settle();assert.equal(f.values.length,1);assert.equal(f.cache.size,0);
});
test('未知时长、超5分钟、超24MB、外站素材不分配音频解码器',()=>{
 for(const patch of [{duration:undefined},{duration:301},{size:25*1024*1024},{url:'https://example.com/audio.wav'}]){
  const f=fixture({load:()=>assert.fail('不得读取不满足本地素材限制的音频')});f.component({asset:{...asset,...patch},start:0,end:2});f.effects[0]();assert(f.values[0].error);
 }
});
test('波形按真实素材入出点截取峰值，无装饰随机柱形，沉默样本保持零高度',()=>{
 const key=[asset.id,asset.url,asset.size,asset.duration].join('|'),f=fixture({state:{key,data:{duration:2,peaks:[0,.25,.5,1]}}});
 const rendered=f.component({asset,start:.5,end:1.5});assert.equal(rendered.type,'svg');assert.equal(rendered.props.viewBox,'0 0 2 32');assert.deepEqual(rendered.props.children.map(path=>path.props.d),['M0.5,12.25v7.5','M1.5,8.5v15']);
 const silent=fixture({state:{key,data:{duration:2,peaks:[0,0]}}}).component({asset,start:0,end:2});assert(silent.props.children.every(path=>path.props.d.endsWith('v0')));
});
