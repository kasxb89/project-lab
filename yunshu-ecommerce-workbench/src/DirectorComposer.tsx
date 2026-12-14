import { directorReferenceLabels } from './director-reference-labels.mjs';
import { partialDirectorPlan } from './director-stream.mjs';
import { copyBrowserText } from './browser-clipboard.mjs';
import { useEffect, useRef, useState } from 'react';
import { ArrowUp, ChevronDown, Copy, Languages, LoaderCircle, Upload, X } from 'lucide-react';
import type { Asset } from '../shared/types';
import type { CreativeTask } from './workspace-api';
import SpeechPromptInput from './SpeechPromptInput';
import './director-composer.css';

export const DIRECTOR_RECOMMENDATIONS = ['直击产品核心痛点','利用新奇场景开场','制造强烈情绪反转','用反常识观点开场','真实痛点引出需求','强烈对比突出差异'];
type Purpose = 'product' | 'person' | 'audio';
export interface DirectorComposerProps {
  prompt: string; maxLength: number; onPromptChange: (text:string)=>void;
  materials: Asset[]; assets: Asset[]; assetRoles: Record<string,string>;
  onRoleChange?: (id:string,role:'reference'|'person'|'background'|'product')=>void;
  onPick: (purpose:Purpose)=>void; onRemove: (id:string)=>void; onPreview: (asset:Asset)=>void;
  language: string; duration: number; scopeKey: string; onSettings: ()=>void; onExit: ()=>void;
  onSubmit: ()=>void|Promise<void>; disabled: boolean; busy: boolean;
  task?: CreativeTask & {checkpoint?:{taskIds?:Record<string,string>}}; scriptText?: string; onApply?: ()=>void; onCancel?: ()=>void;
  onRetry?: ()=>void; onResume?: (allowNewSubmissions:boolean)=>void; onRepair?: (sceneId:string)=>Promise<void>;
  scriptModelName?: string; videoModelName?: string;
  modelLoadState?: 'loading'|'error'|'ready'; modelLoadError?: string; onRetryModels?: ()=>void;
  quoteCaption?: string; quoteError?: string; quotePending?: boolean; onRefreshQuote?: ()=>void;
  warnings?: string[]; error?: string;
}
const typeOf = (asset:Asset) => asset.mime.startsWith('video/')?'video':asset.mime.startsWith('audio/')?'audio':'image';
function ReferenceButtons({ids,assets,onPreview,labels}:{ids:string[];assets:Asset[];onPreview:(asset:Asset)=>void;labels?:Map<string,string>}) {
  return <span className="dc-reference-buttons">{[...new Set(ids)].map(id=>{const asset=assets.find(item=>item.id===id&&!item.archived);return asset?<button type="button" key={id} onClick={()=>onPreview(asset)} title={asset.name}>{typeOf(asset)==='image'?<img src={asset.url} alt=""/>:typeOf(asset)==='video'?<video src={asset.url} muted preload="metadata"/>:null}<span>{labels?.get(id)||directorReferenceLabels(undefined,assets,ids).get(id)||asset.name}</span></button>:<span key={id}>素材已不可用</span>;})}</span>;
}
export function DirectorScript({plan,assets,onPreview,selected}:{plan:Record<string,any>;assets:Asset[];onPreview:(asset:Asset)=>void;selected?:string[]}) {
  const labels=directorReferenceLabels(plan,assets,selected);
  return <article className="dc-script"><h3>{plan.title}</h3>{plan.summary&&<p>{plan.summary}</p>}
    {plan.audience&&<p>目标人群：{plan.audience}</p>}{plan.storyGoal&&<p>创作目标：{plan.storyGoal}</p>}
    {plan.visualStyle&&<section><h4>视觉风格</h4><p>{plan.visualStyle}</p></section>}
    {Array.isArray(plan.subjects)&&plan.subjects.length>0&&<section><h4>主体与参考素材</h4>{plan.subjects.map((subject:any,index:number)=><p key={subject.id||index}><strong>{subject.title}</strong>{subject.description?' · '+subject.description:''} <ReferenceButtons ids={Array.isArray(subject.assetIds)?subject.assetIds:[]} assets={assets} onPreview={onPreview} labels={labels}/></p>)}</section>}
    {(Array.isArray(plan.scenes)?plan.scenes:[]).map((scene:any,index:number)=><section className="dc-shot" key={scene.id||index}><h4>[镜头{index+1}{Number.isFinite(scene.start)&&Number.isFinite(scene.end)?`｜${scene.start}–${scene.end}s`:""}{scene.title?`｜${scene.title}`:""}]</h4>{scene.description&&<p>{scene.description}</p>}{scene.camera&&<p>镜头：{scene.camera}</p>}{scene.beat&&<p>叙事节点：{scene.beat}</p>}{scene.purpose&&<p>叙事目的：{scene.purpose}</p>}{scene.continuityIn&&<p>入镜状态：{scene.continuityIn}</p>}{scene.continuityOut&&<p>出镜衔接：{scene.continuityOut}</p>}{Array.isArray(scene.subjectIds)&&scene.subjectIds.length>0&&<p>稳定主体：{scene.subjectIds.map((id:string)=>plan.subjects?.find((subject:any)=>subject.id===id)?.title||id).join('、')}</p>}{scene.speaker&&<p>说话者：{scene.speaker}</p>}{scene.dialogue&&<p className="dc-dialogue">“{scene.dialogue}”</p>}{scene.sound&&<p>环境音与动作音：{scene.sound}</p>}{scene.music&&<p>背景音乐：{scene.music}</p>}{Array.isArray(scene.assetIds)&&scene.assetIds.length>0&&<p>参考 <ReferenceButtons ids={scene.assetIds.filter((id:string)=>!scene.supportingAssetIds?.includes(id))} assets={assets} onPreview={onPreview} labels={labels}/></p>}{Array.isArray(scene.supportingAssetIds)&&scene.supportingAssetIds.length>0&&<p>辅助参考 <ReferenceButtons ids={scene.supportingAssetIds} assets={assets} onPreview={onPreview} labels={labels}/> · 仅校对服装、陈设与环境，不新增人物或动作</p>}{scene.prompt&&scene.prompt!==scene.description&&<details><summary>执行描述</summary><p>{scene.prompt}</p></details>}</section>)}
    {(plan.continuity||plan.constraints)&&<section><h4>保持与禁止</h4>{plan.continuity&&<><strong>始终保持</strong><p>{plan.continuity}</p></>}{plan.constraints&&<><strong>保持 / 禁止项</strong><p>{plan.constraints}</p></>}</section>}
    {(plan.audioDirections||Array.isArray(plan.audioAssetIds)&&plan.audioAssetIds.length>0)&&<section><h4>声音设计</h4>{plan.audioDirections&&<p>{plan.audioDirections}</p>}{Array.isArray(plan.audioAssetIds)&&plan.audioAssetIds.length>0&&<ReferenceButtons ids={plan.audioAssetIds} assets={assets} onPreview={onPreview} labels={labels}/>}</section>}
    {plan.cta&&<section><h4>收尾引导</h4><p>{plan.cta}</p></section>}
    {Array.isArray(plan.notes)&&plan.notes.length>0&&<section><h4>待核对</h4>{plan.notes.map((note:string,index:number)=><p key={index}>{note}</p>)}</section>}
  </article>;
}

export function DirectorStreamingScript({text,assets,onPreview,selected,incomplete=false}:{text:string;assets:Asset[];onPreview:(asset:Asset)=>void;selected?:string[];incomplete?:boolean}) {
  const plan=partialDirectorPlan(text);
  return <section className={'dc-streaming'+(incomplete?' incomplete':'')} aria-label={incomplete?'未完成的导演稿':'正在编写导演稿'} aria-busy={!incomplete}>{plan&&<DirectorScript plan={plan} assets={assets} onPreview={onPreview} selected={selected}/>}<p className="dc-stream-state" role="status">{incomplete?'导演稿尚未完成，请核对原任务。':'正在编写导演稿…'}</p></section>;
}

export default function DirectorComposer({prompt,maxLength,onPromptChange,materials,assets,assetRoles,onPick,onRemove,onRoleChange,onPreview,language,duration,scopeKey,onSettings,onExit,onSubmit,disabled,busy,task,scriptText,onApply,onCancel,onRetry,onResume,onRepair,scriptModelName,videoModelName,modelLoadState='ready',modelLoadError,onRetryModels,quoteCaption,quoteError,quotePending=false,onRefreshQuote,warnings=[],error}:DirectorComposerProps) {
  const [materialList,setMaterialList]=useState(false),[copied,setCopied]=useState(false),[copyError,setCopyError]=useState(''),[sendError,setSendError]=useState(''),[repairScene,setRepairScene]=useState('');
  const input=useRef<HTMLTextAreaElement>(null),scroll=useRef<HTMLDivElement>(null),sending=useRef(false),repairing=useRef(false),follow=useRef(true);
  const context=useRef({scope:scopeKey,epoch:0,mounted:true}),currentTask=useRef(task?.id);currentTask.current=task?.id;
  if(context.current.scope!==scopeKey){context.current={scope:scopeKey,epoch:context.current.epoch+1,mounted:true};sending.current=false;}
  const running=task?.status==='queued'||task?.status==='running',blocked=modelLoadState!=='ready'||disabled||busy||running||quotePending||!!quoteError||!prompt.trim()&&!materials.some(asset=>typeOf(asset)!=='audio');
  const modelLoadLabel=modelLoadState==='loading'?'读取中…':modelLoadState==='error'?'读取失败':'';
  const quoteStatus=modelLoadState==='loading'?'正在读取模型与参数…':modelLoadState==='error'?'模型与参数读取失败':quoteError?'报价暂不可用':quoteCaption;
  const notices=[...new Set([error,sendError,quoteError,...warnings].filter((note):note is string=>typeof note==='string'&&!!note.trim()).map(note=>note.trim()))];
  const plan=task?.status==='succeeded'&&task.metadata?.director&&typeof task.metadata.director==='object'?task.metadata.director:undefined;
  const referenceLabels=directorReferenceLabels(plan,assets,task?.metadata?.cloneReconstruction?.generationAssetIds||task?.assetIds||materials.map(asset=>asset.id));
  const materialLabels=directorReferenceLabels(plan,assets,materials.map(asset=>asset.id));
  const hasScript=!!plan,failed=task?.status==='failed'||task?.status==='cancelled';
  useEffect(()=>{setRepairScene('');follow.current=true;setCopied(false);setCopyError('');if(scroll.current&&task)scroll.current.scrollTop=0;},[task?.id]);
  useEffect(()=>{if(task?.partialText&&follow.current&&scroll.current)scroll.current.scrollTop=scroll.current.scrollHeight;},[task?.partialText?.length,task?.status]);
  useEffect(()=>{context.current.mounted=true;setMaterialList(false);setCopied(false);setCopyError('');setSendError('');return()=>{context.current.mounted=false;context.current.epoch++;};},[scopeKey]);
  async function copyScript(){if(!scriptText)return;const token={...context.current},taskId=task?.id,current=()=>context.current.mounted&&context.current.scope===token.scope&&context.current.epoch===token.epoch&&currentTask.current===taskId;try{await copyBrowserText(scriptText);if(current()){setCopied(true);setCopyError('');}}catch{if(current())setCopyError('复制失败，请检查浏览器剪贴板权限。');}}
  async function send(){if(blocked||sending.current)return;const token={...context.current},current=()=>context.current.mounted&&context.current.scope===token.scope&&context.current.epoch===token.epoch;sending.current=true;setSendError('');try{await onSubmit();}catch(reason){if(current())setSendError(reason instanceof Error?reason.message:'编导提交失败，请先核对任务队列。');}finally{if(current())sending.current=false;}}
  async function repairSelected(){if(!onRepair||!repairScene||busy||repairing.current)return;repairing.current=true;setSendError('');const originalId=task?.id;try{await onRepair(repairScene);}catch(reason){if(currentTask.current===originalId)setSendError(reason instanceof Error?reason.message:'本地绑定未保存，请核对原任务。');}finally{repairing.current=false;}}
  const groups:Record<Purpose,Asset[]>={product:materials.filter(asset=>typeOf(asset)!=='audio'&&assetRoles[asset.id]!=='person'),person:materials.filter(asset=>typeOf(asset)==='image'&&assetRoles[asset.id]==='person'),audio:materials.filter(asset=>typeOf(asset)==='audio')};
  if(task?.mode==='mock')return <div className="dc-workspace"><p className="dc-task-error" role="alert">正式环境禁止使用模拟导演稿。原记录已保留，请重新生成真实导演稿。</p></div>;
  return <div className="dc-workspace">
    <div className="dc-mode-bar">
      <details className="dc-model-info"><summary>模型分工<ChevronDown size={11}/></summary><dl><div><dt>脚本策划</dt><dd>{modelLoadLabel||scriptModelName||'未配置'}</dd></div><div><dt>视频生成</dt><dd>{modelLoadLabel||videoModelName||'未选择'}</dd></div></dl></details>
      <button type="button" className="dc-exit" disabled={busy} onClick={onExit}>退出编导</button>
    </div>
    <div className="dc-conversation" ref={scroll} role="region" aria-label="编导会话" onScroll={event=>{const view=event.currentTarget;follow.current=view.scrollHeight-view.scrollTop-view.clientHeight<100;}}>
      {!task?<div className="dc-empty"><img src="/source/parity-director-guide.png" alt=""/><h2>你想创作一条什么视频？</h2><div className="dc-recommendations">{DIRECTOR_RECOMMENDATIONS.map(text=><button type="button" key={text} aria-label={'填入提示词：'+text} disabled={busy} onClick={()=>{onPromptChange(text);input.current?.focus();}}>{text}</button>)}</div></div>:<div className="dc-thread">
        <div className="dc-user-message"><p>{task.prompt||'分析所选素材，并生成脚本'}</p><ReferenceButtons ids={task.assetIds} assets={assets} onPreview={onPreview} labels={referenceLabels}/></div>
        {running&&<div className="dc-task-status" role="status"><LoaderCircle size={15} className="spin"/><span>{task.stage||(task.status==='queued'?'等待编导':'正在分析素材并编写脚本')} · {typeof task.progress==='number'?`${Math.round(task.progress)}%`:'处理中'}</span>{onCancel&&<button type="button" onClick={onCancel}>取消</button>}</div>}
        {task.error&&<p className="dc-task-error" role="alert">{task.error}</p>}
        {hasScript?<><DirectorScript plan={plan} assets={assets} onPreview={onPreview} selected={task.assetIds}/><div className="dc-script-actions"><button type="button" aria-label="复制当前脚本" title="复制当前脚本" disabled={!scriptText} onClick={()=>void copyScript()}><Copy size={14}/>{copied&&<span>已复制</span>}</button>{onApply&&<button type="button" className="dc-apply" disabled={busy} onClick={onApply}>应用脚本</button>}</div></>:task.status==='succeeded'&&task.text?<p className="dc-plain-response">{task.text}</p>:null}
        {!hasScript&&task.mode==='live'&&typeof task.partialText==='string'&&task.partialText.length>0&&<DirectorStreamingScript text={task.partialText} assets={assets} onPreview={onPreview} selected={task.assetIds} incomplete={failed}/>}
        {copyError&&<p className="dc-task-error" role="alert">{copyError}</p>}
        {failed&&<div className="dc-recovery"><p>{task.status==='cancelled'?'本地编导已取消。':'本次编导未完成。'}请先核对原任务状态，未自动重新提交。</p>{task.recovery?.reason&&!task.error?.includes(task.recovery.reason)&&<p>{task.recovery.reason}</p>}{task.recovery?.available&&onResume&&<button type="button" disabled={busy} onClick={()=>onResume(task.recovery!.requiresNewSubmissions)}>{task.recovery.requiresNewSubmissions?'继续原任务 · 补齐未提交步骤，可能计费':'继续原任务 · 仅查询与本地恢复'}</button>}{onRepair&&task.recovery?.directorReferenceRepair&&<details className="dc-reference-repair"><summary>补齐遗漏图片 · 不重新编导</summary><p>将遗漏图片补作现有镜头的辅助参考，不新增人物、动作、台词或时长。保存后免费恢复原任务。</p><ReferenceButtons ids={task.recovery.directorReferenceRepair.missingAssetIds} assets={assets} onPreview={onPreview} labels={referenceLabels}/><label>辅助参考镜头<select aria-label="遗漏图片的辅助参考镜头" value={repairScene} disabled={busy} onChange={event=>setRepairScene(event.target.value)}><option value="">请选择现有镜头</option>{task.recovery.directorReferenceRepair.scenes.map(scene=><option key={scene.id} value={scene.id}>{scene.start}–{scene.end}s · {scene.title}</option>)}</select></label><button type="button" disabled={busy||!repairScene} onClick={()=>void repairSelected()}>保存绑定并恢复原任务</button></details>}{onRetry&&<button type="button" disabled={busy||task.recovery?.code==='AMBIGUOUS_UPSTREAM_SUBMISSION'} onClick={onRetry}>重新编导 · 新任务，可能计费</button>}</div>}
      </div>}
    </div>
    <div className="dc-composer">
      <div className="dc-reference-rail">{(['product','person','audio'] as Purpose[]).map((purpose,index)=>{const group=groups[purpose],cover=group[0],label=purpose==='product'?'图片':purpose==='person'?'角色':'声音';return <div className="dc-reference-slot" key={purpose}><button type="button" aria-label={'添加'+label} disabled={busy} onClick={()=>onPick(purpose)}>{cover&&typeOf(cover)==='image'?<img className="dc-slot-cover" src={cover.url} alt=""/>:<img src={'/source/parity-video-slot-'+index+'.png'} alt=""/>}{group.length>0&&<span className="dc-slot-count">{group.length}</span>}<i><Upload size={10}/></i></button>{cover&&<button type="button" className="dc-reference-remove" aria-label={"移除编导参考素材 "+cover.name} title={"移除 "+cover.name} disabled={busy} onClick={()=>onRemove(cover.id)}><X size={11}/></button>}<span>添加{label} <small>(可选)</small></span></div>;})}{materials.length>0&&<button type="button" className="dc-material-count" aria-label="查看已选编导素材" aria-expanded={materialList} onClick={()=>setMaterialList(!materialList)}>已选 {materials.length} 项<ChevronDown size={11}/></button>}</div>
      {materialList&&<div className="dc-material-list"><header><strong>编导参考素材</strong><button type="button" aria-label="关闭编导素材列表" onClick={()=>setMaterialList(false)}><X size={14}/></button></header>{materials.map(asset=><div key={asset.id}><button type="button" onClick={()=>onPreview(asset)}>{typeOf(asset)==='image'?<img src={asset.url} alt=""/>:null}<span>{materialLabels.get(asset.id)||asset.name}</span></button>{onRoleChange&&typeOf(asset)==='image'&&<select aria-label={(materialLabels.get(asset.id)||asset.name)+'用途'} value={assetRoles[asset.id]||'reference'} disabled={busy||running} onChange={event=>onRoleChange(asset.id,event.target.value as 'reference'|'person'|'background'|'product')}><option value="reference">图片参考</option><option value="person">人物参考</option><option value="background">场景参考</option><option value="product">商品参考</option></select>}<button type="button" aria-label={'移除'+asset.name} disabled={busy} onClick={()=>onRemove(asset.id)}><X size={13}/></button></div>)}</div>}
      <textarea ref={input} aria-label="编导创作要求" placeholder="描述创作目标，生成脚本；参考素材可选" value={prompt} maxLength={maxLength} onChange={event=>onPromptChange(event.target.value)} onKeyDown={event=>{if(event.key==='Enter'&&(event.ctrlKey||event.metaKey)&&!event.nativeEvent.isComposing){event.preventDefault();void send();}}}/>
      <footer className="dc-toolbar"><button type="button" className="dc-settings" aria-label="配置脚本语言和视频时长" onClick={onSettings}><Languages size={13}/>{language} · {duration}s<ChevronDown size={11}/></button><span className="dc-quote" role="status" title={quoteStatus}>{quoteStatus}</span><SpeechPromptInput contextKey={scopeKey} disabled={busy} onText={text=>onPromptChange((prompt+text).slice(0,maxLength))}/><button type="button" className="dc-send" aria-label="分析素材并生成脚本" title={modelLoadState!=='ready'?quoteStatus:quoteError?'报价暂不可用，请刷新报价后重试':quotePending?'正在读取任务报价':blocked&&!prompt.trim()&&!materials.some(asset=>typeOf(asset)!=='audio')?'请填写创作要求或添加图片、视频素材':'根据创作要求生成脚本'} disabled={blocked} onClick={()=>void send()}>{busy?<LoaderCircle size={16} className="spin"/>:<ArrowUp size={19}/>}</button></footer>
      {modelLoadState==='error'&&<div className="dc-notice" role="status"><span>模型与参数读取失败，请重试。</span>{modelLoadError&&!notices.includes(modelLoadError.trim())&&<p>{modelLoadError}</p>}{onRetryModels&&<button type="button" className="dc-quote-refresh" disabled={busy} onClick={onRetryModels}>重新读取模型</button>}</div>}
      {notices.length>0&&<div className="dc-composer-notice" role={error||sendError||quoteError?'alert':'status'}>{notices.map(note=><p key={note}>{note}</p>)}{quoteError&&onRefreshQuote&&<button type="button" className="dc-quote-refresh" disabled={busy||quotePending} onClick={onRefreshQuote}>刷新报价</button>}</div>}
    </div>
  </div>;
}
