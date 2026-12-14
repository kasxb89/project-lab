import test from 'node:test';
import assert from 'node:assert/strict';
import { appliedDirectorDocument,editVisibleVideoPrompt } from '../src/applied-director-document.mjs';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import React from 'react';

test('applied director document presents full saved plan and real material bindings without mutating execution input',()=>{
 const asset={id:'mug',name:'真实杯子.png',mime:'image/png'},plan={title:'一杯日常',summary:'完整剧情',subjects:[{title:'杯子',description:'白色陶瓷杯',assetIds:['mug']}],visualStyle:'自然光',continuity:'同一只杯子',constraints:'不改手柄',audioDirections:'安静环境声',audioAssetIds:[],audience:'日常生活用户',storyGoal:'呈现手感',cta:'留一点从容',scenes:[{start:0,end:4,title:'拿起',assetIds:['mug'],description:'拿起杯子',camera:'近景',speaker:'主角',dialogue:'早上好',prompt:'保持杯子细节',purpose:'展示手感',continuityIn:'桌上',continuityOut:'手持',sound:'拿杯声',music:'无'}],notes:['核对杯把']},before=JSON.stringify(plan),doc=appliedDirectorDocument(plan,[asset],['mug'],{mug:'product'});
 assert.equal(JSON.stringify(plan),before);assert.equal(doc.references[0].label,'图片1');
 for(const content of ['剧情概述','素材与职责','主体与素材关系','全片保持','镜头时间轴','镜头1｜0–4s','早上好','保持杯子细节','展示手感','桌上','手持','拿杯声','核对杯把','留一点从容'])assert(doc.text.includes(content),content);
 assert.equal(doc.text,doc.blocks.map(block=>block.text).join('\n'));assert(!doc.text.includes('undefined'));
});
test('manual edit explicitly discards the hidden approved plan without changing the visible text',()=>{
 const value='剧情概述\n已手动修改\n<script>仍然是文本</script>',change=editVisibleVideoPrompt(value);
 assert.deepEqual(change,{prompt:value,directorPlan:undefined,autoDirector:false});
});

async function editorHarness(value='原始正文') {
 const source=await readFile(new URL('../src/VideoPromptEditor.tsx',import.meta.url),'utf8'),parsed=ts.createSourceFile('VideoPromptEditor.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),code=parsed.statements.filter(node=>!ts.isImportDeclaration(node)).map(node=>node.getText(parsed).replace(/^export\s+(?:default\s+)?/,'')).join('\n'),compiled=ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText;
 class Node{constructor(){this.children=[];this.replacements=0;this.textWrites=0;this.value='';}replaceChildren(){this.children=[];this.value='';this.replacements++;}append(child){this.children.push(child);}set textContent(value){this.value=value;this.textWrites++;}get textContent(){return this.value||this.children.map(child=>child.textContent).join('');}get innerText(){return this.value||this.children.map(child=>child.textContent).join('\n');}}
 const rangeCalls=[],fakeDocument={createElement:()=>new Node(),createTextNode:text=>{const node=new Node();node.textContent=text;return node;},createRange:()=>({selectNodeContents:node=>rangeCalls.push(['contents',node]),collapse:value=>rangeCalls.push(['collapse',value])})},selection={toString:()=>'',removeAllRanges:()=>rangeCalls.push(['remove']),addRange:range=>rangeCalls.push(['add',range])},refs=[],effects=[],calls=[];let cursor=0;
 const Component=new Function('React','useRef','useLayoutEffect','document','window',compiled+';return VideoPromptEditor;')(React,value=>refs[cursor++]??(refs[cursor-1]={current:value}),effect=>effects.push(effect),fakeDocument,{getSelection:()=>selection});
 const props={value,contextKey:'draft:1',maxLength:12000,placeholder:'输入提示词',onChange:value=>calls.push(value)},render=()=>{cursor=0;effects.length=0;const tree=Component(props);if(!tree.props.ref.current)tree.props.ref.current=new Node();effects.forEach(effect=>effect());return tree;};
 return {props,render,calls,rangeCalls};
}

test('actual rich editor keeps user DOM/caret across first manual edit and composition rerenders',async()=>{
 const h=await editorHarness(),{props,calls}=h;let tree=h.render(),node=tree.props.ref.current;assert.equal(node.textContent,'原始正文');assert.equal(calls.length,0);
 node.value='用户修改正文';tree.props.onInput();assert.deepEqual(calls,['用户修改正文']);props.value=calls.at(-1);const before=node.replacements;tree=h.render();assert.equal(node.replacements,before,'受控回传不重建光标所在DOM');
 tree.props.onCompositionStart();node.value='用户修改正文输入法中';tree.props.onInput();assert.equal(calls.length,1);tree=h.render();assert.equal(node.replacements,before);tree.props.onCompositionEnd();assert.equal(calls.at(-1),'用户修改正文输入法中');assert.equal(h.rangeCalls.length,0,'正常输入和输入法不重设光标');
 props.value='切换到另一份草稿';props.contextKey='draft:2';tree=h.render();assert.equal(node.textContent,props.value);assert.equal(node.replacements,before+1);assert.equal(calls.length,2,'外部切换不伪造用户编辑或模型请求');
});

test('actual rich editor bounds a 11999-character IME commit once after composition and repairs the caret',async()=>{
 const h=await editorHarness('a'.repeat(11999)),tree=h.render(),node=tree.props.ref.current,writes=node.textWrites;
 tree.props.onCompositionStart();node.value='a'.repeat(11999)+'你好';tree.props.onInput();assert.equal(h.calls.length,0);assert.equal(node.textWrites,writes,'输入法进行中不重建DOM');tree.props.onCompositionEnd();
 assert.equal(h.calls.length,1);assert.equal(h.calls[0].length,12000);assert(h.calls[0].endsWith('你'));assert.equal(node.textContent,h.calls[0]);assert.equal(node.textWrites,writes+1);assert(h.rangeCalls.some(call=>call[0]==='collapse'&&call[1]===false),'超限时光标放在保留正文末尾');
 tree.props.onInput();assert.equal(h.calls.length,1,'compositionend 后重复 input 不重复提交相同正文');
 h.props.value=h.calls[0];h.render();assert.equal(node.textWrites,writes+1,'受控回传不再次裁切');
});

test('actual rich editor bounds paragraph insertion without input.data and preserves a legal final newline',async()=>{
 const h=await editorHarness('a'.repeat(11999));let tree=h.render();const node=tree.props.ref.current;
 let prevented=false;tree.props.onBeforeInput({nativeEvent:{inputType:'insertParagraph',data:null},preventDefault:()=>prevented=true});assert.equal(prevented,false);
 node.value='a'.repeat(11999)+'\n';tree.props.onInput();assert.equal(h.calls.at(-1).length,12000);assert(h.calls.at(-1).endsWith('\n'));assert.equal(h.rangeCalls.length,0);
 h.props.value=h.calls.at(-1);tree=h.render();node.value+='\n';tree.props.onInput();assert.equal(h.calls.at(-1).length,12000);assert.equal(node.textContent,h.calls.at(-1));assert(h.rangeCalls.some(call=>call[0]==='collapse'&&call[1]===false));
});
