import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUp, Check, LoaderCircle, Plus, RotateCcw, Undo2, X } from 'lucide-react';
import type { Asset, ModelCatalog, ModelDescriptor } from '../shared/types';
import { api } from './api';
import { accountApi, creativeQuoteLabel, validCreativeQuote, type CreativeQuote } from './account-api';
import { workspaceApi, workspaceRequest, type CreativeTask } from './workspace-api';
import { workspaceStorageKey } from './workspace-client.mjs';
import AssetPicker from './AssetPicker';
import MediaPreviewDialog from './MediaPreviewDialog';
import SpeechPromptInput from './SpeechPromptInput';
import { withRegionSubmitLock } from './region-submit-lock.mjs';
import { REGION_LIMITS, RegionQuoteChanged, buildRegionRequest, canonicalRegionAssetUrl, createRegionCheckpointStorage, createRegionSubmitter, drawRegionStrokes, normalizeRegionStrokes, regionPoint, regionRecoveryState, safeNewRegionOperation, validateRegionSource, type RegionStroke } from './image-region-edit.mjs';
import './image-region-editor.css';

export interface ImageRegionEditorProps {asset:Asset;sessionId?:string;onClose:()=>void;onResult?:(asset:Asset,task:CreativeTask)=>void;}
type EditorCheckpoint={tool:'region-edit';sourceId:string;sessionId?:string;operationId:string;recordId?:string;prompt:string;modelId?:string;referenceIds:string[];strokes:RegionStroke[];updatedAt:string;submissionIntent?:boolean;taskId?:string;deliveredTaskId?:string;request?:Record<string,any>};
type Review={request:Record<string,any>;quote:CreativeQuote};
const terminal=(task:CreativeTask)=>['succeeded','failed','cancelled'].includes(task.status);
const asError=(value:unknown)=>value instanceof Error?value.message:'图片编辑未完成，请核对任务记录';
const uniqueAssets=(items:Asset[])=>[...new Map(items.map(asset=>[asset.id,asset])).values()];
const pngBlob=(canvas:HTMLCanvasElement)=>new Promise<Blob>((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(new Error('无法导出透明 PNG，请重新打开编辑器')),'image/png'));
function decodeImage(url:string){return new Promise<HTMLImageElement>((resolve,reject)=>{const image=new Image(),timer=setTimeout(()=>{image.src='';reject(new Error('图片读取超时，请重新打开编辑器'));},20000);image.crossOrigin='anonymous';image.onload=()=>{clearTimeout(timer);resolve(image);};image.onerror=()=>{clearTimeout(timer);reject(new Error('无法读取图片，请核对素材是否仍然可用'));};image.src=url;});}
function newCheckpoint(sourceId:string,sessionId?:string):EditorCheckpoint{return{tool:'region-edit',sourceId,...(sessionId?{sessionId}:{}),operationId:crypto.randomUUID(),prompt:'',referenceIds:[],strokes:[],updatedAt:new Date().toISOString()};}

export default function ImageRegionEditor({asset,sessionId,onClose,onResult}:ImageRegionEditorProps) {
  const [loaded,setLoaded]=useState(false),[sourceReady,setSourceReady]=useState(false),[error,setError]=useState(''),[working,setWorking]=useState(false),[pollError,setPollError]=useState('');
  const [prompt,setPrompt]=useState(''),[models,setModels]=useState<ModelDescriptor[]>([]),[modelId,setModelId]=useState(''),[assets,setAssets]=useState<Asset[]>([asset]),[references,setReferences]=useState<Asset[]>([]);
  const [strokes,setStrokes]=useState<RegionStroke[]>([]),[brush,setBrush]=useState(40),[zoom,setZoom]=useState(1),[size,setSize]=useState({width:0,height:0}),[stageSize,setStageSize]=useState({width:1000,height:282});
  const [picker,setPicker]=useState(false),[preview,setPreview]=useState<Asset|null>(null),[review,setReview]=useState<Review|null>(null),[task,setTask]=useState<CreativeTask|null>(null),[locked,setLocked]=useState(false),[resultReady,setResultReady]=useState<Asset|null>(null);
  const dialog=useRef<HTMLElement>(null),stage=useRef<HTMLDivElement>(null),canvas=useRef<HTMLCanvasElement>(null),close=useRef<HTMLButtonElement>(null),sourceImage=useRef<HTMLImageElement|null>(null),mounted=useRef(true),actionLock=useRef(false),drawing=useRef<{pointerId:number;stroke:RegionStroke}|null>(null),strokesRef=useRef<RegionStroke[]>([]),checkpoint=useRef<EditorCheckpoint>(newCheckpoint(asset.id,sessionId)),delivered=useRef<string|null>(null),sourceKey=useRef(asset.id+'|'+(sessionId||''));
  const callbacks=useRef({onClose,onResult,picker,preview});callbacks.current={onClose,onResult,picker,preview};
  const key=workspaceStorageKey('image-region.'+asset.id+'.'+(sessionId||'standalone'));
  const model=models.find(item=>item.id===modelId),fit=size.width&&size.height?Math.min(stageSize.width/size.width,stageSize.height/size.height):1;
  const frozen=!loaded||working||locked||!!task||!!review;
  const actualReferenceCount=1+(strokes.length?1:0)+references.length;
  const capacity=Math.max(0,(model?.capabilities.maxImages||0)-1-(strokes.length?1:0));

  const checkpointStorage=useRef<ReturnType<typeof createRegionCheckpointStorage<EditorCheckpoint>>|null>(null);
  if(!checkpointStorage.current)checkpointStorage.current=createRegionCheckpointStorage<EditorCheckpoint>({storage:localStorage,key,withLock:withRegionSubmitLock});
  async function queryOperation(saved:EditorCheckpoint) {
    const found=await workspaceRequest<CreativeTask & {regionOperationId?:string;regionEdit?:{sourceId:string;sessionId?:string}}>('/api/creative/region-operations/'+saved.operationId);
    if(found.regionOperationId!==saved.operationId||found.regionEdit?.sourceId!==asset.id||(found.regionEdit?.sessionId||'')!==(sessionId||''))throw new Error('查询到的任务与当前编辑操作不匹配，未重复发送');
    await patchCheckpoint({taskId:found.id});return found;
  }
  function adoptCheckpoint(next:EditorCheckpoint) {
    const current=checkpoint.current;
    // An older completed autosave promise cannot move the in-memory state back
    // from intent/task to editing after a later lock holder has advanced it.
    if(current.operationId===next.operationId&&current.submissionIntent&&!next.submissionIntent)return current;
    checkpoint.current=next;return next;
  }
  async function patchCheckpoint(change:Partial<Pick<EditorCheckpoint,'recordId'|'taskId'|'deliveredTaskId'>>) {return adoptCheckpoint(await checkpointStorage.current!.patch(checkpoint.current.operationId,change));}
  const submitter=useRef<ReturnType<typeof createRegionSubmitter>|null>(null);
  function controller() {
    if(submitter.current)return submitter.current;
    submitter.current=createRegionSubmitter({quote:async request=>{const value=await accountApi.quote(request);if(!validCreativeQuote(value))throw new Error('报价响应无效，未发送生成');return value;},isActive:()=>mounted.current,
      writeIntent:async request=>{
        // All writers share this lock, so no delayed autosave can erase intent.
        // The claim and workspace record are both awaited before any model POST.
        const next={...checkpoint.current,submissionIntent:true,request,updatedAt:new Date().toISOString()};
        adoptCheckpoint(await checkpointStorage.current!.claim(next));if(mounted.current)setLocked(true);
        const record=await workspaceApi.create('draft',{title:'图片局部编辑 · '+asset.name,data:next});await patchCheckpoint({recordId:record.id});
      },
      generate:request=>workspaceApi.generate(request),
      saveTask:async next=>{
        await patchCheckpoint({taskId:next.id});if(mounted.current)setTask(next);
        const current=checkpoint.current;if(current.recordId)await workspaceApi.save('draft',current.recordId,{data:current});
      },
      onUnknown:async()=>{if(mounted.current)setLocked(true);const current=checkpoint.current;if(current.recordId)await workspaceApi.save('draft',current.recordId,{data:current});}
    });return submitter.current;
  }
  useEffect(()=>{
    mounted.current=true;let valid=true;
    void (async()=>{
      try{
        canonicalRegionAssetUrl(asset);
        const [image,catalog,list,records]=await Promise.all([decodeImage(canonicalRegionAssetUrl(asset)),workspaceRequest<ModelCatalog>('/api/models'),api.assets(),workspaceApi.records('draft')]);
        if(!valid)return;
        validateRegionSource(asset,image.naturalWidth,image.naturalHeight);sourceImage.current=image;setSize({width:image.naturalWidth,height:image.naturalHeight});setSourceReady(true);setAssets(uniqueAssets([asset,...list]));const regionModels=catalog.images.filter(item=>item.protocol!=='ycapi');setModels(regionModels);
        let local:EditorCheckpoint|undefined;const savedLocal=checkpointStorage.current!.read();if(savedLocal?.tool==='region-edit'&&savedLocal.sourceId===asset.id&&(savedLocal.sessionId||'')===(sessionId||''))local=savedLocal;
        const savedRecords=records.filter(record=>!record.archived&&record.data.tool==='region-edit'&&record.data.sourceId===asset.id&&(record.data.sessionId||'')===(sessionId||''));
        const candidates=[...(local?[local]:[]),...savedRecords.map(record=>({...record.data,recordId:record.id}) as EditorCheckpoint)].filter(item=>typeof item.operationId==='string').sort((a,b)=>Date.parse(b.updatedAt||'')-Date.parse(a.updatedAt||''));
        const saved=candidates[0]||checkpoint.current;
        // Merge the most advanced marker for this operation: a stale editing draft
        // must never erase a task ID or a creation intent after a lost response.
        const same=candidates.filter(item=>item.operationId===saved.operationId),known=same.find(item=>item.taskId),intent=same.some(item=>item.submissionIntent);
        const restored=await checkpointStorage.current!.restore({...saved,...(known?{taskId:known.taskId}:{}),...(intent?{submissionIntent:true}:{})});if(!valid)return;
        checkpoint.current=restored;delivered.current=restored.deliveredTaskId||null;setPrompt(typeof restored.prompt==='string'?restored.prompt:'');const recovered=normalizeRegionStrokes(restored.strokes,image.naturalWidth,image.naturalHeight);strokesRef.current=recovered;setStrokes(recovered);
        setReferences((restored.referenceIds||[]).map(id=>list.find(item=>item.id===id&&!item.archived&&item.mime.startsWith('image/'))).filter((item):item is Asset=>!!item&&item.id!==asset.id));
        const chosen=restored.modelId||regionModels.find(item=>item.executionMode==='live')?.id||regionModels[0]?.id||'';setModelId(chosen);
        const recovery=regionRecoveryState(restored);setLocked(recovery!=='editing');
        if(recovery==='query'){const found=await workspaceApi.task(restored.taskId!);if(valid)setTask(found);}
        else if(recovery==='unknown'){
          if(restored.request?.regionOperationId===restored.operationId){
            try{const found=await queryOperation(restored);if(valid)setTask(found);}
            catch(reason){if(valid)setError('上次创建请求的结果未知，已停止重复发送。'+asError(reason));}
          }else setError('上次创建请求的结果未知，已停止重复发送。请先核对任务队列；本窗口不会自动重试。');
        }
        if(valid)setLoaded(true);
      }catch(reason){if(valid){setError(asError(reason));setLocked(true);setLoaded(true);}}
    })();
    return()=>{valid=false;mounted.current=false;};
  },[]);
  useEffect(()=>{if(sourceKey.current!==asset.id+'|'+(sessionId||'')){setError('编辑来源已变化，请关闭后重新打开编辑器');setLocked(true);}},[asset.id,sessionId]);
  useEffect(()=>{
    const target=stage.current;if(!target)return;const resize=()=>{setStageSize({width:target.clientWidth,height:target.clientHeight});};resize();const observer=new ResizeObserver(resize);observer.observe(target);return()=>observer.disconnect();
  },[]);
  useEffect(()=>{
    const current=canvas.current;if(!current||!size.width)return;const context=current.getContext('2d');if(!context)return;context.clearRect(0,0,size.width,size.height);drawRegionStrokes(context,strokes,'rgba(59,130,246,.45)');
  },[strokes,size]);
  useEffect(()=>{
    if(!loaded||locked||working||task)return;
    const next={...checkpoint.current,prompt,modelId,referenceIds:references.map(item=>item.id),strokes,updatedAt:new Date().toISOString()};
    void checkpointStorage.current!.saveEditing(next).then(saved=>{if(checkpoint.current.operationId===saved.operationId)adoptCheckpoint(saved);}).catch(reason=>{if(mounted.current&&checkpoint.current.operationId===next.operationId&&!checkpoint.current.submissionIntent){setLocked(true);setError('无法保存编辑草稿，当前操作不能发送：'+asError(reason));}});
  },[loaded,prompt,modelId,references,strokes,locked,working,task]);
  useEffect(()=>{
    if(!task||terminal(task))return;let active=true,timer:ReturnType<typeof setTimeout>;
    const poll=async()=>{try{const next=await workspaceApi.task(task.id);if(active){setTask(next);setPollError('');}}catch(reason){if(active)setPollError('任务查询暂时失败：'+asError(reason));}finally{if(active)timer=setTimeout(poll,2000);}};
    timer=setTimeout(poll,1200);return()=>{active=false;clearTimeout(timer);};
  },[task?.id,task?.status]);
  useEffect(()=>{
    if(task?.status!=='succeeded')return;let active=true;const output=task.outputs.find(item=>item.mime.startsWith('image/'));
    if(!output){setError('任务成功但没有可读取的图片，请核对任务详情');return;}
    void decodeImage(canonicalRegionAssetUrl(output)).then(async image=>{
      if(!active)return;if(!image.naturalWidth||!image.naturalHeight)throw new Error('生成图片无法解码');setResultReady(output);
      if(delivered.current!==task.id){
        const next=await patchCheckpoint({deliveredTaskId:task.id});
        if(next.recordId)await workspaceApi.save('draft',next.recordId,{data:next});
        if(!active)return;delivered.current=task.id;callbacks.current.onResult?.(output,task);
      }
    }).catch(reason=>{if(active)setError('结果尚不能读取：'+asError(reason));});
    return()=>{active=false;};
  },[task?.id,task?.status]);
  useEffect(()=>{
    const previous=document.activeElement,overflow=document.body.style.overflow;document.body.style.overflow='hidden';close.current?.focus();
    const keyboard=(event:KeyboardEvent)=>{
      if(callbacks.current.picker||callbacks.current.preview)return;
      if(event.key==='Escape'){event.preventDefault();callbacks.current.onClose();}
      if(event.key==='Tab'&&dialog.current){const controls=[...dialog.current.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),a[href]')],first=controls[0],last=controls.at(-1);if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}}
    };document.addEventListener('keydown',keyboard);return()=>{document.body.style.overflow=overflow;document.removeEventListener('keydown',keyboard);if(previous instanceof HTMLElement&&previous.isConnected)previous.focus();};
  },[]);

  function setDrawing(next:RegionStroke[]){strokesRef.current=next;setStrokes(next);}
  function point(event:ReactPointerEvent<HTMLCanvasElement>){return regionPoint(event.clientX,event.clientY,event.currentTarget.getBoundingClientRect(),size.width,size.height);}
  function startStroke(event:ReactPointerEvent<HTMLCanvasElement>){
    if(frozen||!sourceReady||event.button!==0)return;event.preventDefault();
    if(strokesRef.current.length>=REGION_LIMITS.maxStrokes){setError('笔画较多，请撤销或清空部分笔画后继续');return;}
    const rect=event.currentTarget.getBoundingClientRect(),stroke={size:Math.min(Math.max(size.width,size.height)*2,brush*size.width/rect.width),points:[point(event)]};drawing.current={pointerId:event.pointerId,stroke};event.currentTarget.setPointerCapture(event.pointerId);setDrawing([...strokesRef.current,stroke]);setReview(null);setError('');
  }
  function moveStroke(event:ReactPointerEvent<HTMLCanvasElement>){const current=drawing.current;if(!current||current.pointerId!==event.pointerId||frozen)return;const count=strokesRef.current.reduce((sum,stroke)=>sum+stroke.points.length,0);if(count>=REGION_LIMITS.maxPoints)return;const next=point(event),last=current.stroke.points.at(-1)!;if(Math.hypot(next.x-last.x,next.y-last.y)<.5)return;current.stroke={...current.stroke,points:[...current.stroke.points,next]};setDrawing([...strokesRef.current.slice(0,-1),current.stroke]);}
  function finishStroke(event:ReactPointerEvent<HTMLCanvasElement>){if(drawing.current?.pointerId!==event.pointerId)return;drawing.current=null;try{event.currentTarget.releasePointerCapture(event.pointerId);}catch{/* Capture may already be released by the browser. */}}
  async function exportRegion(){
    if(!strokesRef.current.length)return{};
    const image=sourceImage.current;if(!image)throw new Error('原图尚未读取');
    const mask=document.createElement('canvas'),guide=document.createElement('canvas');mask.width=guide.width=size.width;mask.height=guide.height=size.height;
    const maskContext=mask.getContext('2d'),guideContext=guide.getContext('2d');if(!maskContext||!guideContext)throw new Error('浏览器不支持画布导出');
    maskContext.clearRect(0,0,size.width,size.height);drawRegionStrokes(maskContext,strokesRef.current,'#ffffff');guideContext.drawImage(image,0,0,size.width,size.height);drawRegionStrokes(guideContext,strokesRef.current,'rgba(255,0,0,.45)');
    const [maskBlob,guideBlob]=await Promise.all([pngBlob(mask),pngBlob(guide)]);if([maskBlob,guideBlob].some(blob=>!blob.size||blob.size>REGION_LIMITS.maxBytes))throw new Error('蒙版或标注图超过 20 MB，请缩小原图后重新编辑');
    const metadata={width:size.width,height:size.height},suffix=checkpoint.current.operationId.slice(0,8);
    const savedMask=await api.upload(new File([maskBlob],'编辑蒙版-'+suffix+'.png',{type:'image/png'}),'product',metadata);const savedGuide=await api.upload(new File([guideBlob],'编辑标注-'+suffix+'.png',{type:'image/png'}),'product',metadata);
    if(mounted.current)setAssets(items=>uniqueAssets([...items,savedMask,savedGuide]));return{mask:savedMask,guide:savedGuide};
  }
  async function prepare(){
    if(actionLock.current||frozen||!sourceReady)return;actionLock.current=true;setWorking(true);setError('');
    try{
      if(!prompt.trim())throw new Error('请描述希望如何修改图片');if(!model||model.executionMode!=='live')throw new Error('当前没有可执行的真实图片模型，请先配置模型');
      if(actualReferenceCount>model.capabilities.maxImages)throw new Error(`当前模型最多支持 ${model.capabilities.maxImages} 张实际参考图`);
      // No media generation happens here. These are ordinary local file uploads,
      // followed by the same server validation/quote used for the final request.
      const region=await exportRegion();if(!mounted.current)return;const request={...buildRegionRequest({source:asset,sessionId,prompt,model,references,...region}),regionOperationId:checkpoint.current.operationId};const quote=await accountApi.quote(request);if(!validCreativeQuote(quote))throw new Error('未取得有效报价，未发送生成');if(!mounted.current)return;setReview({request,quote});
    }catch(reason){if(mounted.current)setError(asError(reason));}finally{actionLock.current=false;if(mounted.current)setWorking(false);}
  }
  async function confirm(){
    if(actionLock.current||!review||locked)return;actionLock.current=true;setWorking(true);setError('');
    try{await controller().submit(review.request,review.quote);if(mounted.current)setReview(null);}
    catch(reason){if(mounted.current){if(reason instanceof RegionQuoteChanged&&validCreativeQuote(reason.quote))setReview({request:review.request,quote:reason.quote});setError(asError(reason));}}
    finally{actionLock.current=false;if(mounted.current)setWorking(false);}
  }
  async function refreshTask(){if(!checkpoint.current.taskId&&checkpoint.current.request?.regionOperationId!==checkpoint.current.operationId)return;setWorking(true);try{const next=checkpoint.current.taskId?await workspaceApi.task(checkpoint.current.taskId):await queryOperation(checkpoint.current);if(mounted.current){setTask(next);setPollError('');setError('');}}catch(reason){if(mounted.current)setError(asError(reason));}finally{if(mounted.current)setWorking(false);}}
  async function newOperation(){
    // This is a new explicit operation, never an automatic retry of a paid task.
    if(!task||!safeNewRegionOperation(task)||working||actionLock.current)return;actionLock.current=true;setWorking(true);
    try{const next=await checkpointStorage.current!.startNew(checkpoint.current.operationId,{...newCheckpoint(asset.id,sessionId),prompt,modelId,referenceIds:references.map(item=>item.id),strokes:strokesRef.current},taskId=>workspaceApi.task(taskId));adoptCheckpoint(next);submitter.current=null;delivered.current=null;if(mounted.current){setTask(null);setLocked(false);setResultReady(null);setReview(null);setError('');}}catch(reason){if(mounted.current)setError(asError(reason));}finally{actionLock.current=false;if(mounted.current)setWorking(false);}
  }
  const statusMessage=task?`${task.stage||({queued:'等待执行',running:'正在生成',succeeded:'编辑完成',failed:'生成失败',cancelled:'已取消'}[task.status])} · ${typeof task.progress==='number'?`${Math.round(task.progress)}%`:'处理中'}`:(locked?'已保存创建意图 · 禁止重复发送':strokes.length?'仅涂抹区域将替换，未涂抹像素由服务端保留':'尚未涂抹 · 发送将进行全图精修');
  return createPortal(<div className="ire-backdrop" onMouseDown={event=>{if(event.target===event.currentTarget)onClose();}}><section className="ire-dialog" ref={dialog} role="dialog" aria-modal="true" aria-label="图片局部编辑"><header className="ire-header"><h2>局部编辑</h2><button ref={close} type="button" className="ire-icon" aria-label="关闭图片编辑器" onClick={onClose}><X size={20}/></button></header>
    <div className="ire-stage" ref={stage}>
      {sourceReady&&<><img className="ire-blurred" src={canonicalRegionAssetUrl(asset)} alt="" aria-hidden="true"/><div className="ire-stage-scroll"><div className="ire-scroll-content" style={{minWidth:Math.max(stageSize.width,size.width*fit*zoom),minHeight:Math.max(stageSize.height,size.height*fit*zoom)}}><div className="ire-image" style={{width:size.width*fit*zoom,height:size.height*fit*zoom}}><img src={canonicalRegionAssetUrl(asset)} alt="待编辑图片" draggable={false}/><canvas ref={canvas} width={size.width} height={size.height} aria-label="在要编辑的内容上涂抹" aria-disabled={frozen} onPointerDown={startStroke} onPointerMove={moveStroke} onPointerUp={finishStroke} onPointerCancel={finishStroke} onLostPointerCapture={()=>{drawing.current=null;}}/></div></div></div></>}
      {!sourceReady&&<div className="ire-loading"><LoaderCircle size={22} className="spin"/><span>{loaded?'图片未能载入':'正在读取原图和编辑记录…'}</span></div>}
      <div className="ire-stage-actions"><select aria-label="图片缩放比例" value={zoom} onChange={event=>setZoom(Number(event.target.value))}>{[.5,.75,1,1.25,1.5,2,3].map(value=><option value={value} key={value}>{Math.round(value*100)}%</option>)}</select><button className="ire-icon" type="button" disabled={frozen||!strokes.length} aria-label="清空涂抹" title="清空涂抹" onClick={()=>setDrawing([])}><X size={17}/></button></div>
      <div className="ire-brush"><span>{brush}</span><input aria-label="笔宽" aria-valuetext={brush+' 像素'} type="range" min={10} max={120} step={1} value={brush} disabled={frozen} onChange={event=>setBrush(Number(event.target.value))}/><i style={{width:Math.max(3,brush/6),height:Math.max(3,brush/6)}}/></div>
      <div className="ire-paint-toolbar" role="toolbar" aria-label="绘制操作"><span>在要编辑的内容上涂抹</span><button className="ire-icon" type="button" disabled={frozen||!strokes.length} aria-label="撤销上一笔" title="撤销上一笔" onClick={()=>setDrawing(strokesRef.current.slice(0,-1))}><Undo2 size={16}/></button></div>
    </div>
    <div className="ire-composer"><div className="ire-reference-rail"><button className="ire-reference" type="button" title="查看原图" aria-label="查看原图" onClick={()=>setPreview(asset)}><img src={canonicalRegionAssetUrl(asset)} alt="原图"/><b>1</b></button>{references.map((reference,index)=><div className="ire-reference" key={reference.id}><button className="ire-reference-preview" type="button" title={reference.name} onClick={()=>setPreview(reference)}><img src={canonicalRegionAssetUrl(reference)} alt={reference.name}/><b>{index+2}</b></button><button className="ire-remove-reference" type="button" aria-label={'移除'+reference.name} disabled={frozen} onClick={()=>setReferences(items=>items.filter(item=>item.id!==reference.id))}><X size={11}/></button></div>)}<button className="ire-add-reference" type="button" aria-label="添加参考素材" disabled={frozen||!model||capacity<=0} onClick={()=>setPicker(true)}><Plus size={17}/><span>参考素材</span></button></div>
      <div className="ire-prompt"><textarea aria-label="图片修改描述" placeholder="描述你希望如何修改图片，可输入 @ 引用参考素材…" maxLength={12000} value={prompt} disabled={frozen} onChange={event=>setPrompt(event.target.value)}/>{!frozen&&prompt.endsWith('@')&&<div className="ire-mentions">{[asset,...references].map((reference,index)=><button type="button" key={reference.id} onClick={()=>setPrompt(value=>value+'图片'+(index+1)+' ')}><img src={canonicalRegionAssetUrl(reference)} alt=""/>图片{index+1} · {reference.name}</button>)}</div>}</div>
      <div className="ire-composer-actions"><select aria-label="选择局部编辑图片模型" value={modelId} disabled={frozen} onChange={event=>setModelId(event.target.value)}>{!models.length&&<option value="">暂无图片模型</option>}{models.map(item=><option key={item.id} value={item.id} disabled={item.executionMode!=='live'}>{item.name}{item.executionMode!=='live'?' · 未配置':''}</option>)}</select><span className="ire-price">{review?creativeQuoteLabel(review.quote):'发送前确认费用'}</span><SpeechPromptInput contextKey={'region-edit.'+checkpoint.current.operationId} disabled={frozen} onText={text=>setPrompt(value=>value+(value?'\n':'')+text)}/><button className="ire-send" type="button" aria-label="发送图片编辑" title={!model||model.executionMode!=='live'?'模型未配置':strokes.length?'查看局部编辑报价':'查看全图精修报价'} disabled={frozen||!sourceReady||!prompt.trim()||model?.executionMode!=='live'} onClick={()=>void prepare()}>{working?<LoaderCircle size={17} className="spin"/>:<ArrowUp size={17}/>}</button></div>
    </div>
    <div className="ire-status" role="status"><span>{statusMessage}</span>{task&&!terminal(task)&&<button type="button" disabled={working} onClick={()=>void workspaceApi.cancel(task.id).then(next=>{if(mounted.current)setTask(next);}).catch(reason=>{if(mounted.current)setError(asError(reason));})}>取消任务</button>}{(checkpoint.current.taskId||checkpoint.current.submissionIntent&&checkpoint.current.request?.regionOperationId===checkpoint.current.operationId)&&<button type="button" disabled={working} onClick={()=>void refreshTask()}>查询任务</button>}{task&&terminal(task)&&<button type="button" disabled={working||!safeNewRegionOperation(task)} title={safeNewRegionOperation(task)?'显式创建新的编辑操作，发送前仍需确认费用':'原任务仍有未核对的上游提交，请先恢复或查询'} onClick={()=>void newOperation()}><RotateCcw size={12}/>开始新操作</button>}{resultReady&&<button type="button" onClick={()=>setPreview(resultReady)}><Check size={13}/>查看结果</button>}</div>
    {(error||task?.error||pollError)&&<p className="ire-error" role="alert">{error||task?.error||pollError}</p>}
    {review&&<div className="ire-confirm" role="alertdialog" aria-modal="true" aria-label="确认图片编辑费用"><h3>{strokes.length?'确认局部编辑':'确认全图精修'}</h3><p>{strokes.length?'仅涂抹区域由生成结果替换，其余像素保留原图。':'没有涂抹区域，本次会对整张图片进行精修，无法保证未描述区域像素不变。'}</p><strong>{creativeQuoteLabel(review.quote)}</strong>{!review.quote.enabled&&<p>本地积分计费未启用；真实模型服务仍可能产生费用。</p>}{error&&<p className="ire-error" role="alert">{error}</p>}{!review.quote.sufficientBalance&&<p className="ire-error">积分余额不足，请充值后重新确认。</p>}<div><button type="button" disabled={working||locked} onClick={()=>setReview(null)}>返回修改</button><button type="button" disabled={working||locked||!review.quote.sufficientBalance} onClick={()=>void confirm()}>{working?'正在保存并提交…':'确认并发送一次'}</button></div></div>}
    {picker&&<AssetPicker assets={assets.filter(item=>item.id!==asset.id&&!checkpoint.current.request?.assetIds?.includes(item.id))} accept="image" maxSelection={capacity} initialSelectedIds={references.map(item=>item.id)} title="添加参考图片" description={`当前模型最多 ${model?.capabilities.maxImages||0} 张实际参考图，原图${strokes.length?'和标注图':''}已占用 ${strokes.length?2:1} 个。`} onUploaded={next=>setAssets(items=>uniqueAssets([...items,...next]))} onSelect={next=>{if(next.length>capacity)throw new Error('参考图超过当前模型限制');setReferences(next);setPicker(false);}} onClose={()=>setPicker(false)}/>}
    {preview&&<MediaPreviewDialog asset={preview} onClose={()=>setPreview(null)}/>}
  </section></div>,document.body);
}
