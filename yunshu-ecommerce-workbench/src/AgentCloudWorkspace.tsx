import { agentComposerDraft, readAgentComposerDraft, validateAgentComposerDraft } from './agent-composer-draft.mjs';
import { acceptedAgentSubmission, agentSubmissionBody, agentSubmissionIdentity, createAgentSubmissionState, type AgentSubmissionIntent, type AgentSubmissionState } from './agent-submission-intent.mjs';
import { agentSessionPath, agentSessionRoute, createAgentSessionState } from './agent-session-state.mjs';
import { copyBrowserText } from './browser-clipboard.mjs';
import { containsSimulation } from './production-response.mjs';
import { completedAgentText } from './agent-chat-view.mjs';
import { watchAgentSessionEvents } from './agent-session-events.mjs';
import SpeechPromptInput from './SpeechPromptInput';
import AgentPreviewPanel from './AgentPreviewPanel';
import MediaPreviewDialog from './MediaPreviewDialog';
import ImageRegionEditor from './ImageRegionEditor';
import AgentToolApproval from './AgentToolApproval';
import AgentPreferences from './AgentPreferences';
import { DirectorScript, DirectorStreamingScript } from './DirectorComposer';
import { appliedDirectorDocument } from './applied-director-document.mjs';
import { validateAgentPreferences, type AgentPreferences as Preferences } from '../shared/agent-preferences.mjs';
import { resolveAgentMediaIntent, validAgentAnalysisAsset } from '../shared/agent-media-intent.mjs';
import AgentMessage from './AgentMessage';
import SourceIcon from './SourceIcon';
import SourceVideoPlayer from './SourceVideoPlayer';
import { completedAgentMedia, rejectedAgentTool, type AgentPendingToolApproval } from './agent-tool-view.mjs';
import { sortAgentMediaOutputs } from './agent-output-state.mjs';
import { agentPreviewWidthFromKey, agentPreviewWidthFromPointer, collectAgentPreviewFiles } from './agent-preview-state.mjs';
import { workspaceFetch, workspaceStorageKey } from './workspace-client.mjs';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { ArrowDownToLine, ArrowUp, Check, ChevronDown, Copy, Eraser, FileImage, Film, Hand, List, LoaderCircle, Mic, MoreHorizontal, PanelLeft, PanelLeftOpen, PanelRight, Pencil, Plus, ShieldCheck, Sparkles, Square, SquarePen, Subtitles, Trash2, Upload, Wrench, X } from 'lucide-react';
import type { Asset, AssetKind } from '../shared/types';
import { api } from './api';
import { AssetPicker } from './AssetsWorkspace';
import { inspectAudio, inspectImage, inspectVideo, validateMediaFile } from './media';
import { workspaceApi, workspaceRequest, type CreativeTask } from './workspace-api';
import './agent-cloud.css';

type ApprovalMode = 'request' | 'auto';
type RunStatus = 'awaiting_plan_approval' | 'planning' | 'awaiting_approval' | 'awaiting_tool_approval' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted';
interface AgentStep { id: string; index?: number; title: string; tool: string; prompt: string; assetIds: string[]; roleIds?:string[]; dependsOn: string[]; taskId?: string; task?: CreativeTask & {partialText?:string}; notExecutedReason?:string; }
interface AgentRun { id: string; prompt: string; assetIds: string[]; roleIds?:string[]; roleReferences?:{id:string;title:string;assetIds:string[]}[]; preferences?:Preferences; status: RunStatus; mode: string; approvalMode: ApprovalMode; approvalScope?:'all'|'tools';pendingToolApproval?:AgentPendingToolApproval;toolRejected?:{stepId:string;at:string};errorCode?:string;recovery?:{available:boolean;requiresNewSubmissions:boolean;reason?:string};plan?: { summary: string }; planner?: CreativeTask; steps: AgentStep[]; error?: string; createdAt?:string; completedAt?:string; }
interface AgentSession { id: string; title: string; runs: AgentRun[]; updatedAt: string; }
interface SessionSummary { id: string; title: string; updatedAt: string; status: RunStatus; }
interface SessionTitleDraft {id:string;title:string;initialTitle:string;location:'header'|'history';token:number}
const statusNames: Record<RunStatus, string> = { awaiting_plan_approval: '等待批准', planning: '正在制定计划', awaiting_approval: '计划待批准', awaiting_tool_approval:'等待工具批准', running: '正在执行', succeeded: '已完成', failed: '执行中断', cancelled: '已停止', interrupted: '待恢复' };
const toolNames: Record<string, string> = { text: '文字', image: '图片', video: '视频', director: '编导', quality:'画质增强', erase:'区域擦除' };
const active = (run?: AgentRun) => !!run && !['succeeded', 'failed', 'cancelled', 'interrupted'].includes(run.status);
const post = (value: unknown = {}) => ({ method: 'POST', body: JSON.stringify(value) });
const endpoint = '/api/agent/sessions';
const errorText = (error: unknown) => error instanceof Error ? error.message : '操作未完成，请重试';
function runElapsed(run:AgentRun) {
  if(run.status!=='succeeded'||run.mode!=='live'||typeof run.createdAt!=='string'||typeof run.completedAt!=='string')return null;
  const elapsed=Date.parse(run.completedAt)-Date.parse(run.createdAt);
  if(!Number.isFinite(elapsed)||elapsed<0)return null;
  const seconds=Math.round(elapsed/1000);
  return elapsed<1000?'用时 不到1秒':'用时 '+(seconds>=60?Math.floor(seconds/60)+'分':'')+(seconds%60||seconds<60?seconds%60+'秒':'');
}
function directorResultText(task:CreativeTask,assets:Asset[]) {
  const plan=task.metadata?.director;
  return plan&&Array.isArray(plan.scenes)?appliedDirectorDocument(plan,assets,task.assetIds||[]).text:task.text||'';
}

function ResultVideo({asset,url}:{asset:Asset;url:string}) {
  return <SourceVideoPlayer src={url} name={asset.name}/>;
}

function OutputThumbnail({asset}:{asset:Asset}) {
  const [failed,setFailed]=useState(false),url=`/api/assets/${asset.id}/file`;
  return <span className="agc-output-thumbnail" aria-hidden="true">{!failed&&asset.mime.startsWith('image/')?<img src={url} alt="" loading="lazy" onError={()=>setFailed(true)}/>:!failed&&asset.mime.startsWith('video/')?<video src={url+'#t=0.001'} muted playsInline preload="metadata" tabIndex={-1} onError={()=>setFailed(true)}/>:<Film size={16}/>}</span>;
}

function ResultMedia({asset,onPreview,onEdit,onProcess,disabled=false}:{asset:Asset;onPreview:(asset:Asset)=>void;onEdit?:(asset:Asset)=>void;onProcess?:(asset:Asset,path:string)=>void;disabled?:boolean}) {
  const url=`/api/assets/${asset.id}/file`,image=asset.mime.startsWith('image/'),video=asset.mime.startsWith('video/');
  return <figure className="agc-result" aria-label="结果素材"><div className="agc-result-media">
    <div className="agc-result-toolbar" role="group" aria-label={video?'视频结果操作':image?'图片结果操作':'音频结果操作'}>
      {image&&onEdit&&<button type="button" disabled={disabled} onClick={()=>onEdit(asset)}><SourceIcon name="agent-region-edit" size={16}/>局部编辑</button>}
      {video&&onProcess&&<><button type="button" onClick={()=>onProcess(asset,'/editor')}><SourceIcon name="637be2d262bc1746" size={16}/>视频编辑</button><button type="button" onClick={()=>onProcess(asset,'/toolbox/video-quality-enhance')}><SourceIcon name="dc089d273c85f7f8" size={16}/>画质增强</button><button type="button" onClick={()=>onProcess(asset,'/toolbox/video-subtitle-erase')}><SourceIcon name="58fd2d2c20a6900b" size={16}/>字幕擦除</button><button type="button" onClick={()=>onProcess(asset,'/toolbox/video-watermark-remove')}><SourceIcon name="3bb6dfe49d275c79" size={16}/>水印擦除</button></>}
      <a href={url+'?download=1'} download={asset.name}><SourceIcon name="agent-download" size={16}/>下载</a>
    </div>
    {asset.mime.startsWith('audio/')?<audio controls src={url}/>:<div className="agc-result-stage">{image&&<img className="agc-result-backdrop" src={url} alt="" aria-hidden="true"/>}{video?<ResultVideo key={asset.id} asset={asset} url={url}/>:<button type="button" className="agc-result-open" aria-label={'预览'+asset.name} onClick={()=>onPreview(asset)}><img src={url} alt={asset.name}/></button>}</div>}
  </div><figcaption><span>{asset.name}</span></figcaption></figure>;
}

export default function AgentCloudWorkspace({path,onNavigate}:{path:string;onNavigate:(url:string)=>void}) {
  const [sessions, setSessions] = useState<SessionSummary[]>([]), [session, setSession] = useState<AgentSession | null>(null), [id, setId] = useState('');
  const [recentOpen,setRecentOpen]=useState(true);
  const [sessionReadError,setSessionReadError]=useState('');
  const [initialDraft]=useState(()=>{
    const storageKey=workspaceStorageKey('agentCloud.draft');
    try{
      const prompt=sessionStorage.getItem(workspaceStorageKey('replica.initialPrompt')),assets=sessionStorage.getItem(workspaceStorageKey('replica.initialAssets'));
      const draft=prompt!==null||assets!==null?agentComposerDraft({prompt:prompt||'',assetIds:assets?JSON.parse(assets):[]}):readAgentComposerDraft(localStorage.getItem(storageKey));
      return {storageKey,draft};
    }catch{return {storageKey,draft:agentComposerDraft()};}
  });
  const [prompt, setPrompt] = useState(initialDraft.draft.prompt);
  const [submissionGuard,setSubmissionGuard]=useState<AgentSubmissionState|null>(null),[submissionStorageKey,setSubmissionStorageKey]=useState(''),[submissionIdentityAttempt,setSubmissionIdentityAttempt]=useState(0);
  const [submissionRecovery,setSubmissionRecovery]=useState<{intent:AgentSubmissionIntent|null;error:string}>({intent:null,error:''});
  const submissionBlocked=!submissionGuard||!!submissionRecovery.intent||!!submissionRecovery.error;
  const syncSubmissionRecovery=()=>{if(!submissionGuard)return;try{setSubmissionRecovery({intent:submissionGuard.current(),error:''});}catch(reason){setSubmissionRecovery({intent:null,error:errorText(reason)});}};
  const [assets, setAssets] = useState<Asset[]>([]), [attachments, setAttachments] = useState<string[]>(initialDraft.draft.assetIds);
  const mediaOnlyReady=attachments.length>0&&attachments.every(id=>validAgentAnalysisAsset(assets.find(asset=>asset.id===id)));
  const [roleAssetIds,setRoleAssetIds]=useState<Record<string,string[]>>(initialDraft.draft.roleAssetIds),[draftReady,setDraftReady]=useState(false);
  const [approval, setApproval] = useState<ApprovalMode>('request'), [approvalMenu, setApprovalMenu] = useState(false), [addMenu, setAddMenu] = useState(false), [picker, setPicker] = useState(false), [sidebar, setSidebar] = useState(() => window.innerWidth > 700), [busy, setBusy] = useState(false), [loading, setLoading] = useState(true), [error, setError] = useState('');
  const [preferences,setPreferences]=useState<Preferences>(()=>{try{return validateAgentPreferences(JSON.parse(localStorage.getItem(workspaceStorageKey('agentCloud.preferences'))||'{}'));}catch{return {};}});
  useEffect(()=>{try{localStorage.setItem(workspaceStorageKey('agentCloud.preferences'),JSON.stringify(validateAgentPreferences(preferences)));}catch{setError('偏好设置未能保存在此浏览器，当前选择仍可用于本次发送。');}},[preferences]);
  const changePreferences=(next:Preferences)=>{try{setPreferences(validateAgentPreferences(next));}catch(reason){setError(errorText(reason));}};
  const currentId = useRef(''), mounted = useRef(true), file = useRef<HTMLInputElement>(null), scroll = useRef<HTMLDivElement>(null), submitting = useRef(false),approvalDialog=useRef<HTMLDivElement>(null),approvalTrigger=useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    let alive=true;setSubmissionGuard(null);
    void workspaceRequest('/api/auth/status').then(status=>{
      if(!alive)return;const identity=agentSubmissionIdentity(status,workspaceStorageKey('agentCloud.pendingSubmission'));
      const guard=createAgentSubmissionState({key:identity.key,clientSource:identity.clientSource,storage:{getItem:key=>localStorage.getItem(key),setItem:(key,value)=>localStorage.setItem(key,value),removeItem:key=>localStorage.removeItem(key)}});
      setSubmissionStorageKey(identity.key);setSubmissionGuard(guard);try{setSubmissionRecovery({intent:guard.current(),error:''});}catch(reason){setSubmissionRecovery({intent:null,error:errorText(reason)});}
    }).catch(reason=>{if(alive)setSubmissionRecovery({intent:null,error:'发送身份尚未核实，未发送模型请求。'+errorText(reason)});});
    return()=>{alive=false;};
  },[submissionIdentityAttempt]);
  useEffect(()=>{const changed=(event:StorageEvent)=>{if(event.key===submissionStorageKey||event.key===null)syncSubmissionRecovery();};window.addEventListener('storage',changed);return()=>window.removeEventListener('storage',changed);},[submissionGuard,submissionStorageKey]);
  const addTrigger=useRef<HTMLButtonElement>(null),addDialog=useRef<HTMLDivElement>(null);
  const sessionState=useRef(createAgentSessionState()),initialized=useRef(false),routePath=useRef(path);
  const [subscriptionEpoch,setSubscriptionEpoch]=useState(0);
  const streamSnapshotVersion=useRef(0),sessionView=useRef<AgentSession|null>(null),followReply=useRef(true);
  routePath.current=path;
  const [previewOpen,setPreviewOpen]=useState(false),[previewWidth,setPreviewWidth]=useState(60);
  const [sessionEdits,setSessionEdits]=useState<{id:string;tasks:CreativeTask[]}>({id:'',tasks:[]});
  const [editingImage,setEditingImage]=useState<{asset:Asset;sessionId:string}|null>(null);
  const closeRegionEditor=useCallback(()=>setEditingImage(null),[]);
  const split=useRef<HTMLDivElement>(null),resizePointer=useRef<number|null>(null);
  const previewFiles=useMemo(()=>collectAgentPreviewFiles(session,assets,sessionEdits.id===id?sessionEdits.tasks:[]),[session,assets,sessionEdits,id]);
  const mediaOutputs=useMemo(()=>sortAgentMediaOutputs(completedAgentMedia(session,assets,sessionEdits.id===id?sessionEdits.tasks:[])),[session,assets,sessionEdits,id]);
  const [summaryOpen,setSummaryOpen]=useState(false),[previewAsset,setPreviewAsset]=useState<Asset|null>(null);
  const summaryTrigger=useRef<HTMLButtonElement>(null),summaryPanel=useRef<HTMLElement>(null);
  const summarySeen=useRef({id:'',files:new Set<string>()});
  useEffect(()=>{if(summarySeen.current.id!==id){summarySeen.current={id,files:new Set()};setSummaryOpen(false);setPreviewAsset(null);}if(mediaOutputs.some(asset=>!summarySeen.current.files.has(asset.id))){for(const asset of mediaOutputs)summarySeen.current.files.add(asset.id);setSummaryOpen(true);setPreviewOpen(false);}},[id,mediaOutputs]);
  const togglePreview=()=>{setSummaryOpen(false);setPreviewOpen(value=>!value);};
  const processMedia=(asset:Asset,path:string)=>onNavigate(path+'?assetId='+encodeURIComponent(asset.id));
  const editCandidates=(selected:string,tasks:CreativeTask[])=>tasks.filter(task=>task.tool==='image'&&task.status==='succeeded'&&['live','local'].includes(task.mode)&&task.metadata?.regionEdit?.sessionId===selected);
  useEffect(()=>{
    let alive=true;setEditingImage(null);setSessionEdits({id,tasks:[]});if(!id)return()=>{alive=false;};
    void workspaceApi.tasks().then(tasks=>{if(alive&&mounted.current&&currentId.current===id)setSessionEdits({id,tasks:editCandidates(id,tasks)});}).catch(reason=>{if(alive&&mounted.current&&currentId.current===id)setError('编辑结果读取失败，原文件不会删除。'+errorText(reason));});
    return()=>{alive=false;};
  },[id]);
  const [renaming,setRenaming]=useState<SessionTitleDraft|null>(null),[renameBusy,setRenameBusy]=useState(false),[renameError,setRenameError]=useState('');
  const renameDraft=useRef<SessionTitleDraft|null>(null),renameInput=useRef<HTMLInputElement>(null),renameCounter=useRef(0),renamePending=useRef(new Set<string>());
  const titleRevision=useRef(0),titleChanges=useRef(new Map<string,{revision:number;title:string;updatedAt:string}>());
  const [historyMenu,setHistoryMenu]=useState<{id:string;top:number;left:number}|null>(null),historyMenuRef=useRef<HTMLDivElement>(null);
  useEffect(()=>{if(renaming){renameInput.current?.focus();renameInput.current?.select();}},[renaming?.token]);
  useEffect(()=>{
    if(!historyMenu)return;
    historyMenuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    const close=(event:PointerEvent)=>{if(!(event.target as HTMLElement).closest('.agc-history-actions'))setHistoryMenu(null);};
    const escape=(event:KeyboardEvent)=>{if(event.key==='Escape'){event.preventDefault();setHistoryMenu(null);document.getElementById('agent-history-menu-'+historyMenu.id)?.focus();}};
    document.addEventListener('pointerdown',close);document.addEventListener('keydown',escape);
    return()=>{document.removeEventListener('pointerdown',close);document.removeEventListener('keydown',escape);};
  },[historyMenu]);
  const [copied,setCopied]=useState('');const copyTimer=useRef<ReturnType<typeof setTimeout>|null>(null);
  useEffect(()=>()=>{if(copyTimer.current)clearTimeout(copyTimer.current);},[]);
  const copyText=async(key:string,text:string)=>{
    const selection=sessionState.current.selection();
    try{
      await copyBrowserText(text);if(!mounted.current||!sessionState.current.isCurrent(selection))return;
      if(copyTimer.current)clearTimeout(copyTimer.current);setCopied(key);copyTimer.current=setTimeout(()=>setCopied(''),1800);
    }catch{if(mounted.current&&sessionState.current.isCurrent(selection))setError('复制失败，请选择文字后手动复制。');}
  };
  const copyButton=(key:string,text:string,label:string)=><button type="button" className="agc-message-copy" aria-label={label} title={copied===key?'已复制':label} onClick={()=>void copyText(key,text)}>{copied===key?<Check size={15}/>:<SourceIcon name="agent-copy" size={15}/>}</button>;
  const latest = session?.runs.at(-1), locked = active(latest), hasConversation = !!session?.runs.length;
  useEffect(()=>{if(approvalMenu)approvalDialog.current?.querySelector<HTMLButtonElement>('[role="radio"][aria-checked="true"]')?.focus();},[approvalMenu]);
  useEffect(()=>{
    if(!addMenu&&!approvalMenu)return;
    if(addMenu)addDialog.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    const outside=(event:PointerEvent)=>{
      const target=event.target as Node|null;
      if(target&&[addTrigger,addDialog,approvalTrigger,approvalDialog].some(ref=>ref.current?.contains(target)))return;
      setAddMenu(false);setApprovalMenu(false);
    };
    const escape=(event:KeyboardEvent)=>{
      if(event.key!=='Escape'||event.defaultPrevented)return;
      event.preventDefault();setAddMenu(false);setApprovalMenu(false);
      (addMenu?addTrigger:approvalTrigger).current?.focus();
    };
    document.addEventListener('pointerdown',outside);document.addEventListener('keydown',escape);
    return()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape);};
  },[addMenu,approvalMenu]);
  const approvalKeys=(event:React.KeyboardEvent<HTMLDivElement>)=>{
    if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(event.key))return;
    event.preventDefault();const next=event.key==='Home'?'request':event.key==='End'?'auto':approval==='request'?'auto':'request';
    setApproval(next);event.currentTarget.querySelector<HTMLButtonElement>('[data-approval="'+next+'"]')?.focus();
  };
  const protectTitle=<T extends {id:string;title:string;updatedAt:string}>(value:T,revision:number):T=>{
    const changed=titleChanges.current.get(value.id);
    return changed&&changed.revision>revision?{...value,title:changed.title,updatedAt:value.updatedAt>changed.updatedAt?value.updatedAt:changed.updatedAt}:value;
  };
  const summaries = () => {const revision=titleRevision.current;return workspaceRequest<SessionSummary[]>(endpoint).then(items => { if (mounted.current) setSessions(items.map(item=>protectTitle(item,revision))); });};
  const cancelRename=()=>{renameDraft.current=null;setRenaming(null);setRenameError('');};
  const beginRename=(item:{id:string;title:string},location:'header'|'history')=>{
    if(renamePending.current.size)return;
    const draft={id:item.id,title:item.title,initialTitle:item.title,location,token:++renameCounter.current};renameDraft.current=draft;setRenaming(draft);setRenameError('');setHistoryMenu(null);
  };
  const commitRename=async()=>{
    const draft=renameDraft.current;if(!draft||renamePending.current.has(draft.id))return;
    const title=draft.title.trim();if(!title||title.length>60){setRenameError('会话标题需为 1–60 个字符');return;}
    if(title===draft.initialTitle){cancelRename();return;}
    renamePending.current.add(draft.id);setRenameBusy(true);setRenameError('');
    try{
      const value=await workspaceRequest<AgentSession>(endpoint+'/'+draft.id,{method:'PATCH',body:JSON.stringify({title})});
      if(!mounted.current)return;
      titleChanges.current.set(draft.id,{revision:++titleRevision.current,title:value.title,updatedAt:value.updatedAt});
      setSessions(items=>items.map(item=>item.id===draft.id?{...item,title:value.title,updatedAt:item.updatedAt>value.updatedAt?item.updatedAt:value.updatedAt}:item));
      setSession(current=>current?.id===draft.id?{...current,title:value.title,updatedAt:current.updatedAt>value.updatedAt?current.updatedAt:value.updatedAt}:current);
      if(renameDraft.current?.token===draft.token)cancelRename();
      void summaries().catch(()=>{});
    }catch(reason){if(mounted.current&&renameDraft.current?.token===draft.token)setRenameError(errorText(reason));}
    finally{renamePending.current.delete(draft.id);if(mounted.current)setRenameBusy(false);}
  };
  const titleEditor=()=>renaming&&<div className="agc-title-editor"><input ref={renameInput} aria-label="会话标题" aria-invalid={!!renameError} value={renaming.title} maxLength={60} disabled={renameBusy} onChange={event=>{const current=renameDraft.current;if(!current)return;const next={...current,title:event.target.value};renameDraft.current=next;setRenaming(next);setRenameError('');}} onBlur={()=>void commitRename()} onKeyDown={event=>{if(event.key==='Enter'&&!event.nativeEvent.isComposing){event.preventDefault();void commitRename();}else if(event.key==='Escape'){event.preventDefault();const draft=renameDraft.current;cancelRename();requestAnimationFrame(()=>document.getElementById(draft?.location==='header'?'agent-session-title':'agent-session-'+draft?.id)?.focus());}}}/>{renameError&&<span role="alert">{renameError}</span>}</div>;
  const adopt = (value: AgentSession) => {
    if(currentId.current!==value.id)setSubscriptionEpoch(sessionState.current.select(value.id).epoch);
    currentId.current = value.id;sessionView.current=value;setId(value.id); setSession(value);
    try{localStorage.setItem(workspaceStorageKey('agentCloud.active'), value.id);}catch{/* Conversation persistence is handled by the server. */}
    setAssets(items => { const output = value.runs.flatMap(run => run.steps.flatMap(step => step.task?.outputs || [])); return [...output, ...items.filter(item => !output.some(asset => asset.id === item.id))]; });
  };
  const readCurrentSession=async(opening=false,propagate=false)=>{
    const token=sessionState.current.beginRead(),revision=titleRevision.current,streamVersion=streamSnapshotVersion.current;
    if(!token){if(propagate)throw new Error('当前会话正在更新，请稍后核对');return;}
    try{
      const value=await workspaceRequest<AgentSession>(endpoint+'/'+encodeURIComponent(token.id));
      if(mounted.current&&sessionState.current.acceptRead(token)&&streamSnapshotVersion.current===streamVersion){adopt(protectTitle(value,revision));setSessionReadError('');}
    }catch(reason){
      if(mounted.current&&sessionState.current.acceptRead(token)&&streamSnapshotVersion.current===streamVersion)setSessionReadError(opening?'无法打开该会话：'+errorText(reason)+'。可点击“新任务”继续。':errorText(reason));
      if(propagate)throw reason;
    }finally{sessionState.current.finishRead(token);}
  };
  const select = async (next: string, keepWarning=false, updateUrl=true) => {
    cancelRename();setHistoryMenu(null);setPicker(false);setAddMenu(false);setApprovalMenu(false);setCopied('');setSessionReadError('');
    const selection=sessionState.current.select(next);setSubscriptionEpoch(selection.epoch);
    currentId.current=next;setId(next);setSession(null);setLoading(true);if(!keepWarning)setError('');
    if(updateUrl)onNavigate(agentSessionPath(next));
    try{await readCurrentSession(true);}
    finally{if(mounted.current&&sessionState.current.isCurrent(selection))setLoading(false);}
  };
  const clearCurrentSession=(clearDraft=false)=>{
    cancelRename();setHistoryMenu(null);setSubscriptionEpoch(sessionState.current.select('').epoch);currentId.current='';setId('');setSession(null);setError('');setSessionReadError('');setLoading(false);setAddMenu(false);setApprovalMenu(false);setPicker(false);setCopied('');
    if(clearDraft){setPrompt('');setAttachments([]);setRoleAssetIds({});}
    try{localStorage.removeItem(workspaceStorageKey('agentCloud.active'));}catch{/* URL is authoritative. */}
  };
  const followRoute=(keepWarning=false)=>{
    const route=agentSessionRoute(routePath.current);
    if(!route.valid){clearCurrentSession();setError('会话链接无效，可点击“新任务”继续。');return;}
    if(route.id===currentId.current){if(!route.id)setLoading(false);return;}
    if(route.id)void select(route.id,keepWarning,false);else clearCurrentSession();
  };
  useEffect(() => {
    mounted.current=true;let alive=true;
    void Promise.all([workspaceRequest<SessionSummary[]>(endpoint),api.assets(),workspaceApi.records('role')]).then(([items,files,roles])=>{
      if(!alive||!mounted.current)return;
      const checked=validateAgentComposerDraft(initialDraft.draft,files,roles);
      setSessions(items);setAssets(files);setAttachments(checked.draft.assetIds);setRoleAssetIds(checked.draft.roleAssetIds);setDraftReady(true);
      if(checked.removedAssets||checked.removedRoles)setError(`草稿中 ${checked.removedAssets} 项不可用素材、${checked.removedRoles} 个已改变或未授权角色已移除，请核对后发送。`);
      initialized.current=true;followRoute(true);
    }).catch(reason=>{
      if(alive&&mounted.current){setAttachments([]);setRoleAssetIds({});setDraftReady(true);initialized.current=true;followRoute();setError('草稿参考尚未通过当前工作区核验，已清除未核验引用。'+errorText(reason));}
    });
    sessionStorage.removeItem(workspaceStorageKey('replica.initialPrompt'));sessionStorage.removeItem(workspaceStorageKey('replica.initialAssets'));
    return()=>{alive=false;mounted.current=false;};
  },[]);
  useEffect(()=>{if(initialized.current)followRoute();},[path]);
  useEffect(()=>{if(!draftReady)return;try{localStorage.setItem(initialDraft.storageKey,JSON.stringify(agentComposerDraft({prompt,assetIds:attachments,roleAssetIds})));}catch{setError('浏览器草稿保存失败；已发送对话仍保存在本地服务。');}},[prompt,attachments,roleAssetIds,draftReady]);
  useEffect(()=>{
    const timer=setInterval(()=>{void summaries().catch(()=>{});void readCurrentSession();},1200);
    return()=>clearInterval(timer);
  },[]);
  useEffect(()=>{
    if(!id)return;const selection=sessionState.current.selection();if(selection.id!==id)return;
    const controller=new AbortController(),current=()=>mounted.current&&!controller.signal.aborted&&sessionState.current.isCurrent(selection)&&currentId.current===id;
    void watchAgentSessionEvents({sessionId:id,fetchImpl:workspaceFetch,signal:controller.signal,onSnapshot:({session:value})=>{
      if(!current()||submitting.current)return;
      const previous=sessionView.current;if(previous?.id===id&&typeof previous.updatedAt==='string'&&typeof value.updatedAt==='string'&&value.updatedAt<previous.updatedAt)return;
      const changed=titleChanges.current.get(id),revision=changed&&value.updatedAt<=changed.updatedAt?changed.revision-1:titleRevision.current;
      streamSnapshotVersion.current++;adopt(protectTitle(value,revision));setSessionReadError('');
    },onDisconnect:()=>{if(current())void readCurrentSession();}}).catch(()=>{if(current())void readCurrentSession();});
    return()=>controller.abort();
  },[id,subscriptionEpoch]);
  useEffect(()=>{followReply.current=true;},[id]);
  useEffect(()=>{if(followReply.current)scroll.current?.scrollTo({top:scroll.current.scrollHeight,behavior:latest?.steps.some(step=>step.task?.status==='running'&&step.task.partialText)?'auto':'smooth'});},[session?.runs.length,latest?.status,latest?.pendingToolApproval?.stepId,latest?.pendingToolApproval?.quoteFingerprint,latest?.steps.filter(step=>step.task?.status==='succeeded').length,latest?.steps.reduce((length,step)=>length+(step.task?.partialText?.length||0),0)]);
  const newChat=()=>{clearCurrentSession(true);onNavigate(agentSessionPath());};
  const act = async (action: string, body: unknown = {},propagate=false) => {
    if(submitting.current||!currentId.current)return;
    const token=sessionState.current.beginMutation(),revision=titleRevision.current;submitting.current=true;setBusy(true);setError('');
    try{
      const value=await workspaceRequest<AgentSession>(endpoint+'/'+encodeURIComponent(token.id)+'/'+action,post(body));
      if(mounted.current&&sessionState.current.acceptMutation(token))adopt(protectTitle(value,revision));
      await summaries().catch(()=>{});
    }catch(reason){if(mounted.current&&sessionState.current.acceptMutation(token))setError(errorText(reason));if(propagate)throw reason;}
    finally{sessionState.current.finishMutation(token);submitting.current=false;if(mounted.current)setBusy(false);}
  };
  const send = async () => {
    if(submitting.current||!submissionGuard||submissionBlocked||locked||loading||!prompt.trim()&&!attachments.length)return;
    if(attachments.length>12){setError('最多选择 12 项参考素材，请移除多余附件后发送');return;}
    const token=sessionState.current.beginMutation(),revision=titleRevision.current;submitting.current=true;setBusy(true);setError('');setApprovalMenu(false);setAddMenu(false);
    let intent:AgentSubmissionIntent|undefined,posted=false,accepted=false;
    try{
      const messagePrompt=prompt.trim()||resolveAgentMediaIntent('',attachments.map(id=>assets.find(asset=>asset.id===id))).prompt;
      intent=submissionGuard.begin({sessionId:token.id,request:{prompt:messagePrompt,assetIds:attachments,roleIds:Object.keys(roleAssetIds).filter(id=>roleAssetIds[id].length&&roleAssetIds[id].every(assetId=>attachments.includes(assetId))),approvalMode:approval,approvalScope:'tools',preferences:validateAgentPreferences(preferences)}});syncSubmissionRecovery();
      posted=true;
      const value=await workspaceRequest<AgentSession>(token.id?endpoint+'/'+encodeURIComponent(token.id)+'/messages':endpoint,post(agentSubmissionBody(intent)));
      const restored=acceptedAgentSubmission(intent,value);
      accepted=true;submissionGuard.clear(intent.id);if(mounted.current)syncSubmissionRecovery();
      if(restored.archived){if(mounted.current&&sessionState.current.acceptMutation(token))setError('原发送已受理，但会话已归档；未重新提交模型请求。');await summaries().catch(()=>{});return;}
      if(mounted.current&&sessionState.current.acceptMutation(token)){
        adopt(protectTitle(value,revision));setPrompt('');setAttachments([]);setRoleAssetIds({});onNavigate(agentSessionPath(value.id));
      }
      await summaries().catch(()=>{});
    }catch(reason){
      let retained=posted&&!accepted;
      if(intent&&!accepted){const failure=reason as {status?:number;code?:string},status=failure.status;try{if(posted&&!(Number.isInteger(status)&&Number(status)>=400&&Number(status)<500&&![408,499].includes(Number(status))&&failure.code!=='AGENT_REQUEST_CONFLICT'))submissionGuard.unknown(intent.id);else{submissionGuard.clear(intent.id);retained=false;}}catch{retained=true;/* A changed/unreadable receipt remains blocked until exact-ID recovery. */}if(mounted.current)syncSubmissionRecovery();}
      if(mounted.current&&sessionState.current.acceptMutation(token))setError(errorText(reason)+(retained?'；请先核对原请求，当前发送记录已保留，不会自动重复发送。':''));
    }
    finally{sessionState.current.finishMutation(token);submitting.current=false;if(mounted.current)setBusy(false);}
  };
  const acceptRecoveredSubmission=(intent:AgentSubmissionIntent,result:unknown,selection:ReturnType<typeof sessionState.current.selection>,query=false)=>{
    if(!submissionGuard)throw new Error('发送身份尚未核实，请重新读取身份。');
    const restored=acceptedAgentSubmission(intent,result,{query});submissionGuard.clear(intent.id);if(!mounted.current)return;syncSubmissionRecovery();
    if(restored.archived){setError('原发送已受理，但会话已归档；未重新提交模型请求。');return;}
    if(!sessionState.current.isCurrent(selection)||currentId.current!==intent.sessionId)return;
    let unchanged=false;try{const current={prompt:prompt.trim()||resolveAgentMediaIntent('',attachments.map(id=>assets.find(asset=>asset.id===id))).prompt,assetIds:attachments,roleIds:Object.keys(roleAssetIds).filter(id=>roleAssetIds[id].length&&roleAssetIds[id].every(assetId=>attachments.includes(assetId))),approvalMode:approval,approvalScope:'tools',preferences:validateAgentPreferences(preferences)};unchanged=JSON.stringify(current)===JSON.stringify(intent.request);}catch{/* A changed draft remains intact. */}
    adopt(restored.session);if(unchanged){setPrompt('');setAttachments([]);setRoleAssetIds({});}onNavigate(agentSessionPath(restored.session.id));
  };
  const checkSubmission=async()=>{
    if(busy||submitting.current||!submissionGuard||!submissionRecovery.intent)return;
    const selection=sessionState.current.selection(),token=sessionState.current.beginMutation(),intent=submissionRecovery.intent;submitting.current=true;setBusy(true);setError('');
    try{
      const result=await workspaceRequest('/api/agent/requests/'+intent.id);acceptRecoveredSubmission(intent,result,selection,true);await summaries().catch(()=>{});
    }catch(reason){if(mounted.current&&sessionState.current.isCurrent(selection))setError('原请求核对未完成，请稍后再查询。'+errorText(reason));}
    finally{sessionState.current.finishMutation(token);submitting.current=false;if(mounted.current)setBusy(false);}
  };
  const retrySubmission=async()=>{
    if(busy||submitting.current||!submissionGuard||!submissionRecovery.intent)return;
    const selection=sessionState.current.selection(),token=sessionState.current.beginMutation(),expected=submissionRecovery.intent;submitting.current=true;setBusy(true);setError('');
    try{const intent=submissionGuard.retry(expected.id);syncSubmissionRecovery();const result=await workspaceRequest(intent.sessionId?endpoint+'/'+encodeURIComponent(intent.sessionId)+'/messages':endpoint,post(agentSubmissionBody(intent)));acceptRecoveredSubmission(intent,result,selection);await summaries().catch(()=>{});}
    catch(reason){try{submissionGuard.unknown(expected.id);}catch{/* Never replace an original receipt after an ambiguous retry. */}if(mounted.current){syncSubmissionRecovery();if(sessionState.current.isCurrent(selection))setError('原请求仍待核对；仅使用原请求ID和原参数，未创建另一条请求。'+errorText(reason));}}
    finally{sessionState.current.finishMutation(token);submitting.current=false;if(mounted.current)setBusy(false);}
  };
  const selectReferences=async(items:Asset[],roleIds:string[]=[])=>{
    const selection=sessionState.current.selection();
    const chosen=[...new Set(items.map(item=>item.id))];
    if(chosen.length>12)throw new Error('最多选择 12 项参考素材');
    setBusy(true);setError('');
    try{
      const bindings:Record<string,string[]>={};
      if(roleIds.length){const roles=await workspaceApi.records('role');for(const id of roleIds){const role=roles.find(role=>role.id===id&&!role.archived&&role.data.authorized===true),images=(role?.data.imageIds||[]).filter((id:unknown):id is string=>typeof id==='string'&&!!id);if(!images.length||!images.every((id:string)=>items.some(asset=>asset.id===id)))throw new Error('角色素材已改变，请重新选择角色');bindings[id]=images;}}
      if(mounted.current&&sessionState.current.isCurrent(selection)){setAttachments(chosen);setRoleAssetIds(bindings);setPicker(false);}
    }finally{if(mounted.current&&sessionState.current.isCurrent(selection))setBusy(false);}
  };
  const openPicker=async()=>{
    if(busy||locked||loading)return;
    const selection=sessionState.current.selection();setBusy(true);setError('');setAddMenu(false);
    try{const files=await api.assets();if(mounted.current&&sessionState.current.isCurrent(selection)){setAssets(files);setPicker(true);}}
    catch(reason){if(mounted.current&&sessionState.current.isCurrent(selection))setError('素材库刷新失败，请稍后重试。'+errorText(reason));}
    finally{if(mounted.current&&sessionState.current.isCurrent(selection))setBusy(false);}
  };
  const upload = async (files: File[]) => {
    if (files.length + attachments.length > 12) { setError('最多选择 12 项参考素材'); return; }
    const selection=sessionState.current.selection();setBusy(true); setError(''); setAddMenu(false);
    try {
      for (const item of files) {
        if(!mounted.current||!sessionState.current.isCurrent(selection))return;
        const kind: AssetKind = item.type.startsWith('video/') || /\.(mov|mp4|webm|avi)$/i.test(item.name) ? 'reference' : item.type.startsWith('audio/') || /\.(mp3|wav|m4a|ogg|aac)$/i.test(item.name) ? 'audio' : 'image';
        validateMediaFile(kind, item);
        const metadata = kind === 'reference' ? await inspectVideo(item) : kind === 'audio' ? await inspectAudio(item) : await inspectImage(item);
        if(!mounted.current||!sessionState.current.isCurrent(selection))return;
        const asset=await api.upload(item,kind,metadata);if(!mounted.current)return;setAssets(items=>[asset,...items]);if(sessionState.current.isCurrent(selection))setAttachments(items=>[...items,asset.id]);
      }
    } catch (reason) { if(mounted.current&&sessionState.current.isCurrent(selection))setError(errorText(reason)); } finally { if(mounted.current&&sessionState.current.isCurrent(selection))setBusy(false); }
  };

  const archive = async (item: SessionSummary) => { const selection=sessionState.current.selection();setHistoryMenu(null);setError('');try{await workspaceRequest(endpoint+'/'+encodeURIComponent(item.id),{method:'DELETE'});if(!mounted.current)return;if(sessionState.current.isCurrent(selection)&&currentId.current===item.id)newChat();await summaries();}catch(reason){if(mounted.current&&sessionState.current.isCurrent(selection))setError(errorText(reason));} };
  const refreshTool=async()=>{if(!currentId.current)throw new Error('当前会话已关闭');await readCurrentSession(false,true);};
  const openRegionEditor=(asset:Asset)=>{
    if(!id||busy||locked||loading)return;
    const allowed=previewFiles.find(file=>file.kind==='asset'&&file.asset.id===asset.id&&file.mime.startsWith('image/'));
    if(!allowed||allowed.kind!=='asset'){setError('这张图片已不在当前会话的可用文件中，请刷新后核对');return;}
    setEditingImage({asset:allowed.asset,sessionId:id});
  };
  const refreshEditedResults=async(selected:string)=>{
    try{const [files,tasks]=await Promise.all([api.assets(),workspaceApi.tasks()]);if(mounted.current&&currentId.current===selected){setAssets(files);setSessionEdits({id:selected,tasks:editCandidates(selected,tasks)});}}
    catch{if(mounted.current&&currentId.current===selected)setError('编辑结果已保存，但文件列表刷新失败；刷新页面后可重新读取。');}
  };
  const renderToolsRun=(run:AgentRun,canResume:boolean,requiresNew:boolean,unsubmitted:number)=><div className="agc-response agc-tools-response">{run.status!=='succeeded'&&<div className="agc-run-status"><Wrench size={14}/><span>{rejectedAgentTool(run)?'已拒绝本次工具请求':statusNames[run.status]}</span></div>}{run.plan&&<details className="agc-tool-process"><summary>{runElapsed(run)||'工具过程'}</summary><p>{run.plan.summary}</p><ol>{run.steps.map(step=><li key={step.id}><strong>{step.title}</strong><span>{step.task?.stage||step.notExecutedReason||(step.id===run.pendingToolApproval?.stepId?'等待允许':step.task?.status||'尚未执行')}</span><details><summary>查看指令与引用</summary><p>{step.prompt}</p>{!!step.roleIds?.length&&<p>引用角色：{step.roleIds.map(id=>run.roleReferences?.find(role=>role.id===id)?.title||'用户所选角色').join('、')}</p>}{step.task?.tool==='director'&&step.task.text&&<pre>{step.task.text}</pre>}</details>{step.task?.error&&<p className="agc-error">{step.task.error}</p>}</li>)}</ol></details>}{run.steps.map(step=>{const task=step.task;if(!task)return null;return <div className="agc-tool-result" key={step.id}>{['image','video','quality','erase'].includes(step.tool)&&['queued','running'].includes(task.status)&&<div className="agc-generation-pending" role="status"><LoaderCircle size={19} className="agc-spin"/><p>{task.stage}</p>{Number.isFinite(task.progress)&&<><progress value={task.progress??undefined} max={100}/><small>{typeof task.progress==='number'?`${Math.round(task.progress)}%`:'处理中'}</small></>}</div>}{step.tool==='text'&&task.tool==='chat'&&task.mode==='live'&&['running','failed','cancelled'].includes(task.status)&&typeof task.partialText==='string'&&task.partialText.length>0&&<section className={'agc-tool-text agc-streaming-text'+(['failed','cancelled'].includes(task.status)?' incomplete':'')} aria-label={['failed','cancelled'].includes(task.status)?'未完成的回复':'正在回复'} aria-busy={task.status==='running'}><AgentMessage text={task.partialText} className="agc-assistant-text"/><p className="agc-stream-state" role="status">{['failed','cancelled'].includes(task.status)?'回复未完成，请核对原任务。':'正在回复…'}</p></section>}{step.tool==='director'&&task.tool==='director'&&task.mode==='live'&&task.status!=='succeeded'&&task.partialText&&<DirectorStreamingScript text={task.partialText} assets={assets} onPreview={setPreviewAsset} selected={task.assetIds} incomplete={['failed','cancelled'].includes(task.status)}/>}{task.status==='succeeded'&&<>{step.tool==='text'&&task.text&&<div className="agc-tool-text"><AgentMessage text={task.text} className="agc-assistant-text"/>{copyButton(task.id+':assistant',task.text,'复制回复')}</div>}{step.tool==='director'&&(task.text||task.metadata?.director)&&<section className="agc-director-result" aria-label="导演稿"><h3>导演稿</h3>{task.metadata?.director&&Array.isArray(task.metadata.director.scenes)?<DirectorScript plan={task.metadata.director} assets={assets} onPreview={setPreviewAsset} selected={task.assetIds}/>:<AgentMessage text={task.text||''} className="agc-assistant-text"/>}{copyButton(task.id+':director',directorResultText(task,assets),'复制导演稿')}</section>}{task.outputs.map(asset=><ResultMedia asset={asset} key={asset.id} onPreview={setPreviewAsset} onEdit={openRegionEditor} onProcess={processMedia} disabled={busy||locked||loading}/>)}</>}</div>;})}{run.status==='awaiting_tool_approval'&&run.approvalMode==='request'&&run.pendingToolApproval&&!rejectedAgentTool(run)&&<AgentToolApproval key={run.id+':'+run.pendingToolApproval.quoteFingerprint} runId={run.id} pending={run.pendingToolApproval} disabled={busy||run!==latest} onDecision={(decision,body)=>act(decision,body,true)} onRefresh={refreshTool}/>}{run.error&&<p className="agc-error" role="alert">{run.error}</p>}{['failed','interrupted','cancelled'].includes(run.status)&&canResume&&run===latest&&<>{requiresNew&&<p className="agc-summary">{run.recovery?.available===true&&run.recovery.requiresNewSubmissions===true?(run.recovery.reason||'原请求在核价前被拒绝，可重新核价后继续。'):<>{unsubmitted?`尚有 ${unsubmitted} 个步骤未提交。`:''}恢复流程后，新增的图片或视频请求仍需逐项确认。</>}</p>}<button className="agc-resume" disabled={busy} onClick={()=>void act('resume',{runId:run.id,allowNewSubmissions:requiresNew})}>{run.recovery?.available===true&&run.recovery.requiresNewSubmissions===true?'重新核价并继续':requiresNew?'恢复流程并逐项确认':'恢复已提交步骤 · 不新建模型请求'}</button></>}</div>;
  const renderSession=(item:SessionSummary)=><div className={'agc-session-row'+(item.id===id?' selected':'')} key={item.id}>{renaming?.id===item.id&&renaming.location==='history'?titleEditor():<button type="button" id={'agent-session-'+item.id} className="agc-session-main" disabled={busy} title={item.title} aria-current={item.id===id?'page':undefined} onClick={()=>void select(item.id)}>{item.title}</button>}<div className={'agc-history-actions'+(historyMenu?.id===item.id?' menu-open':'')}><button type="button" id={'agent-history-menu-'+item.id} className="agc-history-more" aria-label={'更多会话操作：'+item.title} aria-haspopup="menu" aria-expanded={historyMenu?.id===item.id} disabled={busy||renameBusy} onClick={event=>{const rect=event.currentTarget.getBoundingClientRect();setHistoryMenu(current=>current?.id===item.id?null:{id:item.id,top:Math.max(8,Math.min(rect.bottom+4,window.innerHeight-88)),left:Math.max(8,Math.min(rect.right-148,window.innerWidth-156))});}}><MoreHorizontal size={16}/></button>{historyMenu?.id===item.id&&<div className="agc-history-menu" role="menu" aria-label="会话操作" ref={historyMenuRef} style={{top:historyMenu.top,left:historyMenu.left}} onKeyDown={event=>{if(event.key==='Tab'){setHistoryMenu(null);return;}if(!['ArrowUp','ArrowDown','Home','End'].includes(event.key))return;event.preventDefault();const buttons=[...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')],index=buttons.indexOf(document.activeElement as HTMLButtonElement),next=event.key==='Home'?0:event.key==='End'?buttons.length-1:(index+(event.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length;buttons[next]?.focus();}}><button type="button" role="menuitem" onClick={()=>beginRename(item,'history')}><Pencil size={14}/>重命名</button><button type="button" role="menuitem" disabled={busy||!['succeeded','failed','cancelled'].includes(item.status)} onClick={()=>void archive(item)}><Trash2 size={14}/>删除</button></div>}</div></div>;
  const renderRun = (run: AgentRun) => {
    if(containsSimulation(run))return <article className="agc-turn" key={run.id}><p className="agc-error" role="alert">此历史记录无法在正式环境执行或作为生成结果使用。</p></article>;
    const recoveries = [run.planner, ...run.steps.map(step => step.task)].filter((task): task is CreativeTask => !!task && ['failed', 'cancelled'].includes(task.status));
    const unsubmitted=run.steps.filter(step=>!step.taskId).length;
    const quoteRecovery = run.recovery?.available===true&&run.recovery.requiresNewSubmissions===true;
    const requiresNew = quoteRecovery||unsubmitted>0||(!run.plan&&run.planner?.status==='succeeded')||recoveries.some(task => task.recovery?.requiresNewSubmissions);
    const canResume = !rejectedAgentTool(run)&&run.mode === 'live' && recoveries.every(task => task.recovery?.available) && (quoteRecovery || !!run.plan || !!run.planner);
    const chatText=completedAgentText(run),elapsed=chatText!==null?runElapsed(run):null;
    return <article className="agc-turn" key={run.id}>
      <div className="agc-user"><p>{run.prompt}</p>{run.assetIds.length > 0 && <div className="agc-reference-list">{run.assetIds.map(assetId=>{const asset=assets.find(item=>item.id===assetId&&!item.archived);return asset?<button key={assetId} type="button" className="agc-reference-chip" aria-label={'预览参考素材 '+asset.name} onClick={()=>setPreviewAsset(asset)}>{asset.mime.startsWith('image/')?<img src={asset.url} alt=""/>:<Film size={20}/>}<span>{asset.name}</span></button>:<small key={assetId}>参考素材已不可用</small>;})}</div>}{copyButton(run.id+':user',run.prompt,'复制用户消息')}</div>
      {chatText!==null?<div className="agc-response agc-plain-response">{elapsed&&<p className="agc-elapsed" title="从本轮发送到完成的总用时，包含审批等待。">{elapsed}</p>}<AgentMessage text={chatText} className="agc-assistant-text"/><div className="agc-message-actions">{copyButton(run.id+':assistant',chatText,'复制回复')}</div></div>:run.approvalScope==='tools'&&run.mode==='live'?renderToolsRun(run,canResume,requiresNew,unsubmitted):<div className="agc-response"><div className="agc-run-status">{['planning', 'running'].includes(run.status) ? <LoaderCircle size={16} className="agc-spin"/> : run.status === 'succeeded' ? <Check size={16}/> : <span className="agc-status-dot"/>}<span>{statusNames[run.status]}</span></div>
        {run.status === 'awaiting_plan_approval' && <div className="agc-approval-card"><Hand size={20}/><div><strong>批准分析并制定计划</strong><p>会调用文字模型分析你的想法{run.assetIds.length ? '和参考素材' : ''}。计划生成后，执行前会再次请你确认。</p></div><button disabled={busy} onClick={() => void act('approve', { runId: run.id, stage: 'plan' })}>批准规划</button></div>}
        {run.plan && <><p className="agc-summary">{run.plan.summary}</p><ol className="agc-steps">{run.steps.map(step => <li key={step.id}><div className="agc-step-title"><span>{step.task?.status === 'succeeded' ? <Check size={13}/> : step.task && ['queued', 'running'].includes(step.task.status) ? <LoaderCircle size={13} className="agc-spin"/> : step.index !== undefined ? Number(step.index) + 1 : run.steps.indexOf(step) + 1}</span><strong>{step.title}</strong><small>{toolNames[step.tool]}</small><small>{step.task?.stage || (run.status === 'awaiting_approval' ? '待批准' : '等待执行')}</small></div><details><summary>查看指令{step.dependsOn.length ? '与依赖' : ''}</summary><p>{step.prompt}</p>{!!step.roleIds?.length&&<small>引用角色：{step.roleIds.map(id=>run.roleReferences?.find(role=>role.id===id)?.title||'用户所选角色').join('、')}</small>}{step.dependsOn.length > 0 && <small>接收前面 {step.dependsOn.length} 个步骤的文字与素材输出</small>}</details>{step.task && ['running', 'queued'].includes(step.task.status) && <progress value={step.task.progress??undefined} max={100}/>} {step.task?.error && <p className="agc-error">{step.task.error}</p>}{step.tool==='text'&&step.task?.tool==='chat'&&step.task.mode==='live'&&['running','failed','cancelled'].includes(step.task.status)&&typeof step.task.partialText==='string'&&step.task.partialText.length>0&&<section className="agc-streaming-text" aria-label={['failed','cancelled'].includes(step.task.status)?'未完成的回复':'正在回复'} aria-busy={step.task.status==='running'}><AgentMessage text={step.task.partialText} className="agc-assistant-text"/><p className="agc-stream-state" role="status">{['failed','cancelled'].includes(step.task.status)?'回复未完成，请核对原任务。':'正在回复…'}</p></section>}{step.tool==='director'&&step.task?.tool==='director'&&step.task.mode==='live'&&step.task.status!=='succeeded'&&step.task.partialText&&<DirectorStreamingScript text={step.task.partialText} assets={assets} onPreview={setPreviewAsset} selected={step.assetIds} incomplete={['failed','cancelled'].includes(step.task.status)}/>}{step.task?.text && <pre className="agc-text-result">{step.task.text}</pre>}{step.task?.outputs?.map(asset => <ResultMedia asset={asset} key={asset.id} onPreview={setPreviewAsset} onEdit={openRegionEditor} onProcess={processMedia} disabled={busy||locked||loading}/>)}{step.taskId && <small className="agc-task-id">任务 {step.taskId.slice(0, 8)}</small>}</li>)}</ol></>}
        {run.status === 'awaiting_approval' && <div className="agc-approval-card"><ShieldCheck size={20}/><div><strong>执行这份计划？</strong><p>共 {run.steps.length} 个步骤，会依次提交以上模型请求并保存结果。模型调用按服务商用量计费。</p></div><button disabled={busy} onClick={() => void act('approve', { runId: run.id, stage: 'execute' })}>批准并执行</button></div>}
        {run.error && <p className="agc-error" role="alert">{run.error}</p>}
        {['failed', 'interrupted', 'cancelled'].includes(run.status) && canResume && run === latest && <>{requiresNew&&<p className="agc-summary">{quoteRecovery?(run.recovery?.reason||'原请求在核价前被拒绝，可重新核价后继续。'):<>{unsubmitted?`尚有 ${unsubmitted} 个步骤未提交。`:'原步骤尚有未提交部分。'}继续会提交新的模型请求，可能产生费用。</>}</p>}<button className="agc-resume" disabled={busy} onClick={() => void act('resume', { runId: run.id, allowNewSubmissions: requiresNew })}>{quoteRecovery ? '重新核价并继续' : requiresNew ? '批准剩余模型请求并继续' : '恢复已提交步骤 · 不新建模型请求'}</button></>}
      </div>}
    </article>;
  };
  return <section className={'agent-cloud' + (sidebar ? '' : ' agc-sidebar-collapsed')}>
    <aside className="agc-sidebar"><header><strong>Agent</strong><button aria-label="收起最近会话" onClick={() => setSidebar(false)}><SourceIcon name="agent-panel-left" size={20}/></button></header><button className="agc-new" onClick={newChat} disabled={busy||loading}><SourceIcon name="agent-new-chat" size={20}/>新任务</button><button type="button" className="agc-recent-heading" aria-expanded={recentOpen} aria-controls="agent-recent-sessions" onClick={()=>setRecentOpen(value=>!value)}>最近<ChevronDown size={12}/></button><div id="agent-recent-sessions" className="agc-session-list" hidden={!recentOpen}>{sessions.length ? sessions.map(renderSession) : null}</div></aside>
    <div className={'agc-workspace'+(previewOpen?' agc-preview-open':'')} ref={split} style={{'--agc-preview-width':previewWidth+'%'} as CSSProperties}><div id="agent-chat-panel" className={'agc-main'+(hasConversation?' agc-has-conversation':'')+(summaryOpen&&!previewOpen?' agc-summary-visible':'')}><button className="agc-expand-sidebar" aria-label="展开最近会话" onClick={() => setSidebar(true)}><SourceIcon name="agent-panel-left" size={20}/></button><button className="agc-corner-toggle" aria-label={previewOpen?'关闭预览侧栏':'展开预览侧栏'} aria-expanded={previewOpen} aria-controls="agent-preview-panel" onClick={togglePreview}><SourceIcon name="agent-panel-right" size={20} className="source-panel-right"/></button>
      {hasConversation&&session&&<header className="agc-chat-header">{renaming?.id===session.id&&renaming.location==='header'?titleEditor():<button type="button" id="agent-session-title" className="agc-session-title" aria-label={'重命名会话：'+session.title} disabled={renameBusy||busy} onClick={()=>beginRename(session,'header')}>{session.title}</button>}<button ref={summaryTrigger} type="button" className="agc-summary-toggle" aria-label="查看输出" title="查看输出" aria-expanded={summaryOpen} aria-controls="agent-output-summary" onClick={()=>{setPreviewOpen(false);setSummaryOpen(value=>!value);}} onKeyDown={event=>{if(event.key==='ArrowDown'){event.preventDefault();setPreviewOpen(false);setSummaryOpen(true);requestAnimationFrame(()=>summaryPanel.current?.querySelector<HTMLButtonElement>('button')?.focus());}}}><SourceIcon name="agent-summary" size={20}/></button></header>}
      {summaryOpen&&!previewOpen&&<section ref={summaryPanel} id="agent-output-summary" className="agc-output-summary" aria-label="当前会话输出" onKeyDown={event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();setSummaryOpen(false);summaryTrigger.current?.focus();}}}><h2>输出</h2>{mediaOutputs.length?<ul aria-label="输出文件">{mediaOutputs.map(asset=><li key={asset.id}><button type="button" aria-label={'预览'+asset.name} onClick={()=>setPreviewAsset(asset)}><OutputThumbnail asset={asset}/><span className="agc-output-name" title={asset.name}>{asset.name}</span><small>{asset.mime.startsWith('image/')?'图片':asset.mime.startsWith('video/')?'视频':'音频'}</small></button></li>)}</ul>:<p className="agc-output-empty">当前会话暂无输出文件，生成完成后会显示在这里。</p>}</section>}
      {hasConversation && <div className="agc-conversation" ref={scroll} onScroll={event=>{const view=event.currentTarget;followReply.current=view.scrollHeight-view.scrollTop-view.clientHeight<80;}}><div>{session.runs.map(renderRun)}</div></div>}
      <div className={'agc-composer-wrap' + (hasConversation ? ' with-conversation' : '')}>{!hasConversation && <h1>{loading ? '正在读取对话…' : '今天想做点什么？'}</h1>}
        {hasConversation&&<p className="agc-ai-notice">AI生成可能有误 请核查重要信息</p>}
        {submissionBlocked&&!busy&&(!loading||!!submissionRecovery.error||!!submissionRecovery.intent)&&<section className="agc-submission-recovery" aria-label="核对原发送请求" role="alert"><strong>{submissionGuard?'原发送结果尚未核对':'发送身份尚未核实'}</strong><p>{submissionRecovery.error||'已保留原请求ID和原素材参数。查询不会重新发送，恢复只使用原请求ID，不会创建另一条请求。'}</p><div>{!submissionGuard?<button type="button" disabled={busy} onClick={()=>setSubmissionIdentityAttempt(value=>value+1)}>重新读取发送身份</button>:<><button type="button" disabled={busy||!submissionRecovery.intent} onClick={()=>void checkSubmission()}>核对原请求 · 仅查询</button><button type="button" disabled={busy||!submissionRecovery.intent} onClick={()=>void retrySubmission()}>恢复原发送 · 同一请求ID</button></>}</div></section>}
        <div className="agc-composer"><textarea aria-label="描述你的想法" aria-describedby="agent-billing-notice" placeholder="描述你的想法" maxLength={12000} value={prompt} disabled={busy || loading || locked} onChange={event => setPrompt(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }}/>
          {!!attachments.length && <div className="agc-attachments">{attachments.map(assetId => { const asset = assets.find(item => item.id === assetId); return <span key={assetId}>{asset?.mime.startsWith('image/') ? <img src={asset.url} alt=""/> : <Film size={17}/>}<span>{asset?.name || '参考素材'}</span><button aria-label={'移除 ' + (asset?.name || '参考素材')} disabled={busy || locked} onClick={() => {setAttachments(items => items.filter(item => item !== assetId));setRoleAssetIds(current=>Object.fromEntries(Object.entries(current).filter(([,ids])=>!ids.includes(assetId))));}}><X size={12}/></button></span>; })}</div>}
          <div className="agc-composer-footer"><div className="agc-add"><button ref={addTrigger} aria-label="添加素材" aria-haspopup="menu" aria-controls="agent-add-menu" aria-expanded={addMenu} disabled={busy || locked || loading} onClick={() => { setAddMenu(value => !value); setApprovalMenu(false); }} onKeyDown={event=>{if(event.key==='ArrowDown'){event.preventDefault();setAddMenu(true);setApprovalMenu(false);}}}><SourceIcon name="agent-plus" size={22}/></button>{addMenu && <div ref={addDialog} id="agent-add-menu" className="agc-popover agc-add-menu" role="menu" aria-label="添加素材" onKeyDown={event=>{
            if(event.key==='Tab'){event.preventDefault();setAddMenu(false);(event.shiftKey?addTrigger:approvalTrigger).current?.focus();return;}
            if(!['ArrowUp','ArrowDown','Home','End'].includes(event.key))return;
            event.preventDefault();const buttons=[...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')],index=buttons.indexOf(document.activeElement as HTMLButtonElement),next=event.key==='Home'?0:event.key==='End'?buttons.length-1:(index+(event.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length;buttons[next]?.focus();
          }}><button type="button" role="menuitem" tabIndex={-1} onClick={()=>{setAddMenu(false);file.current?.click();}}><Upload size={16}/>从本地上传</button><button type="button" role="menuitem" tabIndex={-1} onClick={() => void openPicker()}><FileImage size={16}/>从素材库选择</button></div>}</div><div className="agc-approval-control"><button ref={approvalTrigger} className="agc-approval-toggle" aria-haspopup="dialog" aria-controls="agent-approval-dialog" disabled={busy || locked} aria-label="偏好设置" title={approval==='request'?'请求批准':'自动批准'} aria-expanded={approvalMenu} onClick={() => { setApprovalMenu(value => !value); setAddMenu(false); }}>{approval === 'request' ? <SourceIcon name="agent-hand" size={18}/> : <SourceIcon name="agent-auto" size={18}/>}<span>偏好设置</span><ChevronDown size={11}/></button>{approvalMenu && <div ref={approvalDialog} id="agent-approval-dialog" className="agc-popover agc-approval-menu" role="dialog" aria-label="偏好设置" onKeyDown={event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();setApprovalMenu(false);approvalTrigger.current?.focus();}}}><AgentPreferences value={preferences} onChange={changePreferences} disabled={busy||locked}><p>如何批准 Agent 操作？</p><div role="radiogroup" aria-label="批准方式" onKeyDown={approvalKeys}><button role="radio" data-approval="request" aria-checked={approval==='request'} tabIndex={approval==='request'?0:-1} onClick={()=>{setApproval('request');setApprovalMenu(false);approvalTrigger.current?.focus();}}><SourceIcon name="agent-request" size={20}/><span><strong>请求批准</strong><small>文字规划、回复与编导按量计费；图片、视频等工具逐项确认</small></span>{approval==='request'&&<Check size={15}/>}</button><button className="automatic" role="radio" data-approval="auto" aria-checked={approval==='auto'} tabIndex={approval==='auto'?0:-1} onClick={()=>{setApproval('auto');setApprovalMenu(false);approvalTrigger.current?.focus();}}><SourceIcon name="agent-auto" size={20}/><span><strong>自动批准</strong><small>按当前人民币报价自动执行，并扣除对应积分</small></span>{approval==='auto'&&<Check size={15}/>}</button></div></AgentPreferences></div>}</div><div className="agc-footer-spacer"/><SpeechPromptInput buttonClassName="agc-mic" disabled={busy||locked||loading} contextKey={id} onText={text=>setPrompt(value=>(value+text).slice(0,12000))}/>{locked ? <button className="agc-send" aria-label="停止当前计划" disabled={busy} onClick={() => void act('cancel')}><Square size={14} fill="currentColor"/></button> : <button className="agc-send" aria-label="发送想法" disabled={busy || loading || submissionBlocked || !prompt.trim()&&!mediaOnlyReady} onClick={() => void send()}>{busy ? <LoaderCircle className="agc-spin" size={18}/> : <SourceIcon name="agent-send" size={18}/>}</button>}</div>
        </div><p id="agent-billing-notice" className="agc-billing-notice">文字规划、回复与编导按电商-api当前人民币价目表计费。{approval==='request'?'图片、视频等工具逐项确认。':'当前为自动批准，工具调用也会自动执行并扣除积分。'}</p>{attachments.length>12&&<p className="agc-error agc-composer-error" role="alert">当前草稿保留了 {attachments.length} 项参考素材；本条消息最多选择 12 项，请移除多余附件后发送。</p>}{(error||sessionReadError) && <p className="agc-error agc-composer-error" role="alert">{error||sessionReadError}</p>}{copied&&<span className="agc-copy-status" role="status">已复制</span>}
      </div>
    </div>{previewOpen&&<><div className="agc-preview-separator" role="separator" aria-label="调整对话与预览宽度" aria-orientation="vertical" aria-controls="agent-chat-panel agent-preview-panel" aria-valuemin={22} aria-valuemax={75} aria-valuenow={previewWidth} aria-valuetext={'预览占'+previewWidth+'%'} tabIndex={0} onPointerDown={event=>{if(event.button!==0)return;event.preventDefault();resizePointer.current=event.pointerId;event.currentTarget.setPointerCapture(event.pointerId);}} onPointerMove={event=>{if(resizePointer.current!==event.pointerId||!split.current)return;setPreviewWidth(agentPreviewWidthFromPointer(split.current.getBoundingClientRect(),event.clientX));}} onPointerUp={event=>{if(resizePointer.current!==event.pointerId)return;resizePointer.current=null;if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId);}} onPointerCancel={()=>{resizePointer.current=null;}} onLostPointerCapture={()=>{resizePointer.current=null;}} onKeyDown={event=>{const next=agentPreviewWidthFromKey(previewWidth,event.key,event.shiftKey);if(next!==null){event.preventDefault();setPreviewWidth(next);}}}/><AgentPreviewPanel key={workspaceStorageKey('agent-preview.'+(id||'new'))} files={previewFiles} onClose={()=>setPreviewOpen(false)} onEditImage={openRegionEditor} disabled={busy||locked||loading}/></>}</div><input ref={file} hidden type="file" multiple accept="image/*,video/mp4,video/quicktime,video/webm,video/x-msvideo,video/avi,.avi,audio/*" onChange={event => { void upload(Array.from(event.target.files || [])); event.target.value = ''; }}/>
    {editingImage&&editingImage.sessionId===id&&previewFiles.some(file=>file.kind==='asset'&&file.asset.id===editingImage.asset.id)&&<ImageRegionEditor key={workspaceStorageKey('agent-edit.'+editingImage.sessionId+'.'+editingImage.asset.id)} asset={editingImage.asset} sessionId={editingImage.sessionId} onClose={closeRegionEditor} onResult={()=>void refreshEditedResults(editingImage.sessionId)}/>}
    {previewAsset&&previewFiles.some(file=>file.kind==='asset'&&file.asset.id===previewAsset.id)&&<MediaPreviewDialog asset={previewAsset} assets={mediaOutputs.some(asset=>asset.id===previewAsset.id)?mediaOutputs:undefined} onAssetChange={setPreviewAsset} onClose={()=>setPreviewAsset(null)}/>}
    {picker && <AssetPicker assets={assets} accept="all" maxSelection={12} allowEmptySelection initialSelectedIds={attachments} initialRoleIds={Object.keys(roleAssetIds).filter(id=>roleAssetIds[id].length&&roleAssetIds[id].every(assetId=>attachments.includes(assetId)))} onClose={() => setPicker(false)} onUploaded={items => setAssets(current => [...items, ...current])} onSelect={(items,roleIds)=>selectReferences(items,roleIds)}/>} 
  </section>;
}
