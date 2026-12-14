import SpeechPromptInput from './SpeechPromptInput';
import { workspaceStorageKey } from './workspace-client.mjs';
import { useEffect, useRef, useState } from 'react';
import { ArrowUp, AudioLines, Check, ChevronDown, Copy, Download, Film, History, Image as ImageIcon, LoaderCircle, MessageSquare, Mic, PanelLeftClose, Plus, Search, SlidersHorizontal, Square, Trash2, Upload, UserRound, Video, X } from 'lucide-react';
import type { Asset, AssetKind } from '../shared/types';
import { api } from './api';
import { assetAlias, formatBytes, formatDuration, inspectAudio, inspectVideo, validateMediaFile } from './media';
import { workspaceApi, type CreativeTask, type WorkspaceRecord } from './workspace-api';
import './agent.css';

type Tool = 'chat' | 'image' | 'video' | 'director';
interface Message { id: string; role: 'user' | 'assistant'; content: string; assetIds: string[]; taskId?: string; createdAt: string; }
interface ChatData { messages: Message[]; taskIds: string[]; draft: string; attachmentIds: string[]; tool: Tool; settings: { ratio: string; resolution: string; duration: number; audio: boolean; imageResolution: string }; }
const toolNames: Record<Tool, string> = { chat: '文字对话', image: '生成图片', video: '生成视频', director: '编写脚本' };
const tools: Tool[] = ['chat', 'image', 'video', 'director'];
const toolIcons = { chat: MessageSquare, image: ImageIcon, video: Video, director: Film };
const activeTask = (task?: CreativeTask) => task?.status === 'queued' || task?.status === 'running';
const mediaType = (asset: Asset) => asset.mime.startsWith('video/') ? 'video' : asset.kind === 'audio' || asset.mime.startsWith('audio/') ? 'audio' : 'image';
const errorText = (error: unknown) => error instanceof Error ? error.message : '操作失败，请重试。';
const emptyData = (): ChatData => ({ messages: [], taskIds: [], draft: '', attachmentIds: [], tool: 'chat', settings: { ratio: '9:16', resolution: '768P', duration: 6, audio: true, imageResolution: '2k' } });
function chatData(value: Record<string, any> = {}): ChatData {
  const defaults = emptyData();
  return { ...defaults, ...value, tool: tools.includes(value.tool) ? value.tool : 'chat', settings: { ...defaults.settings, ...value.settings },
    messages: Array.isArray(value.messages) ? value.messages.filter(item => item && ['user', 'assistant'].includes(item.role) && typeof item.content === 'string').map(item => ({ ...item, id: typeof item.id === 'string' ? item.id : crypto.randomUUID(), assetIds: Array.isArray(item.assetIds) ? item.assetIds.filter((id: unknown) => typeof id === 'string') : [], createdAt: item.createdAt || new Date().toISOString() })) : [],
    taskIds: Array.isArray(value.taskIds) ? value.taskIds.filter((id: unknown) => typeof id === 'string') : [],
    draft: typeof value.draft === 'string' ? value.draft : '', attachmentIds: Array.isArray(value.attachmentIds) ? value.attachmentIds.filter((id: unknown) => typeof id === 'string').slice(0,50) : [] };
}
function initialDraft(): ChatData {
  try {
    const fromHome = sessionStorage.getItem(workspaceStorageKey('replica.initialPrompt'));
    const assetIds = sessionStorage.getItem(workspaceStorageKey('replica.initialAssets'));
    if (fromHome || assetIds) { sessionStorage.removeItem(workspaceStorageKey('replica.initialPrompt')); sessionStorage.removeItem(workspaceStorageKey('replica.initialAssets')); const parsed=assetIds?JSON.parse(assetIds):[]; return { ...emptyData(), draft: fromHome||'', attachmentIds:Array.isArray(parsed)?parsed.filter((id:unknown)=>typeof id==='string').slice(0,50):[] }; }
    return chatData(JSON.parse(localStorage.getItem(workspaceStorageKey('agent.newDraft')) || '{}'));
  } catch { return emptyData(); }
}
function MediaPreview({ asset, controls = false }: { asset: Asset; controls?: boolean }) {
  return mediaType(asset) === 'video' ? <video src={asset.url} playsInline controls={controls} muted={!controls} preload="metadata"/> : mediaType(asset) === 'audio' ? controls ? <audio src={asset.url} controls preload="metadata"/> : <AudioLines size={26}/> : <img src={asset.url} alt={asset.name} loading="lazy"/>;
}
function MaterialPicker({ assets, libraries, selected, onClose, onSelect, onUploaded }: { assets: Asset[]; libraries: WorkspaceRecord[]; selected: string[]; onClose: () => void; onSelect: (ids: string[]) => void; onUploaded: (assets: Asset[]) => void }) {
  const [chosen,setChosen] = useState(selected); const [tab,setTab] = useState('assets'); const [query,setQuery] = useState(''); const [library,setLibrary] = useState(''); const [type,setType] = useState('all'); const [source,setSource] = useState('all'); const [busy,setBusy] = useState(false); const [error,setError] = useState(''); const [recording,setRecording] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null); const dialog = useRef<HTMLElement>(null); const recorder = useRef<MediaRecorder | null>(null); const microphone = useRef<MediaStream | null>(null); const mounted = useRef(true); const stopTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    dialog.current?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !recording) { event.preventDefault(); onClose(); }
      if (event.key !== 'Tab') return;
      const items = Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not([hidden]),select,[tabindex="0"]') || []);
      const first=items[0], last=items.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    document.addEventListener('keydown',key);
    return () => { document.removeEventListener('keydown',key); before?.focus(); };
  },[onClose,recording]);
  useEffect(() => { mounted.current=true; return () => { mounted.current=false; if(stopTimer.current)clearTimeout(stopTimer.current); if(recorder.current?.state==='recording')recorder.current.stop(); microphone.current?.getTracks().forEach(track=>track.stop()); }; },[]);
  const available = assets.filter(asset => !asset.archived && (tab !== 'faces' || asset.kind === 'person') && (!library || asset.libraryId === library) && (type === 'all' || mediaType(asset) === type) && (source === 'all' || (source === 'generated') === (asset.source === 'generated')) && asset.name.toLowerCase().includes(query.toLowerCase()));
  const toggle = (id: string) => { if(chosen.includes(id))setChosen(chosen.filter(item=>item!==id)); else if(chosen.length<50)setChosen([...chosen,id]); else setError('参考素材最多选择 50 项。'); };
  const upload = async (files: File[]) => {
    if (!files.length) return;
    if (files.length+chosen.length>50) { setError('加上现有选择后超过 50 项，请减少上传数量。'); return; }
    setBusy(true); setError(''); const added: Asset[]=[];
    try {
      for (const file of files) {
        const kind: AssetKind = tab==='faces' ? 'person' : file.type.startsWith('video/') || /\.(mp4|mov|avi|webm)$/i.test(file.name) ? 'reference' : file.type.startsWith('audio/') || /\.(mp3|wav|m4a)$/i.test(file.name) ? 'audio' : 'image';
        validateMediaFile(kind,file);
        const metadata = kind==='reference' ? await inspectVideo(file) : kind==='audio' ? await inspectAudio(file) : {};
        const asset = await api.upload(file,kind,{ ...metadata, ...(library ? { libraryId:library } : {}) });
        added.push(asset); onUploaded([asset]); if(mounted.current)setChosen(ids=>[...ids,asset.id]);
      }
    } catch (reason) { if(mounted.current)setError(`${errorText(reason)}${added.length ? ` 已成功保存 ${added.length} 项。` : ''}`); }
    finally { if(mounted.current)setBusy(false); }
  };
  const record = async () => {
    if (recording) { recorder.current?.stop(); return; }
    if (chosen.length>=50) { setError('参考素材已达到 50 项，请先移除一项。'); return; }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder==='undefined') { setError('当前浏览器不支持录音，可上传已有音频。'); return; }
    try {
      setError(''); const stream = await navigator.mediaDevices.getUserMedia({audio:true});
      if(!mounted.current){stream.getTracks().forEach(track=>track.stop());return;}
      microphone.current=stream; const chunks: Blob[]=[]; const instance = new MediaRecorder(stream); recorder.current=instance;
      instance.ondataavailable=event=>{if(event.data.size)chunks.push(event.data);};
      instance.onerror=()=>{if(mounted.current)setError('录音失败，请重新录制或上传音频。'); instance.stop();};
      instance.onstop=()=>{if(stopTimer.current)clearTimeout(stopTimer.current);stream.getTracks().forEach(track=>track.stop());microphone.current=null;if(!mounted.current)return;setRecording(false);if(chunks.length)void upload([new File(chunks,`录音-${new Date().toISOString().replace(/[:.]/g,'-')}.webm`,{type:instance.mimeType||'audio/webm'})]);};
      instance.start(250);setRecording(true);stopTimer.current=setTimeout(()=>{if(instance.state==='recording')instance.stop();},60000);
    } catch { microphone.current?.getTracks().forEach(track=>track.stop());setError('无法使用麦克风，请允许浏览器录音权限或上传音频。');setRecording(false); }
  };
  return <div className="agent-overlay" onClick={()=>{if(!busy&&!recording)onClose();}}><section ref={dialog} tabIndex={-1} className="agent-material-dialog" role="dialog" aria-modal="true" aria-label="选择参考素材" onClick={event=>event.stopPropagation()}>
    <header><button className="agent-picker-file" aria-label="选择文件" disabled={busy||recording} onClick={()=>{if(fileInput.current){fileInput.current.value='';fileInput.current.click();}}}><Upload size={15}/></button><h2>选择参考素材</h2><span className="agent-picked-count">已选 {chosen.length}/50</span><button className="agent-picker-close" aria-label="关闭素材选择器" disabled={busy||recording} onClick={onClose}><X size={19}/></button></header>
    <div className="agent-material-content">
    <div className="agent-library-tabs" role="tablist" aria-label="素材来源"><button role="tab" aria-selected={tab==='assets'} onClick={()=>{setTab('assets');setLibrary('');}}>我的资产</button><button role="tab" aria-selected={tab==='faces'} onClick={()=>{setTab('faces');setType('image');setLibrary('');}}>人脸库</button></div>
    <div className="agent-picker-filters"><select aria-label="按资产库筛选" value={library} onChange={event=>setLibrary(event.target.value)}><option value="">按资产库筛选</option>{libraries.map(item=><option key={item.id} value={item.id}>{item.title}</option>)}</select><label className="agent-search"><Search size={16}/><input type="search" aria-label="搜索素材文件名" placeholder="文件名搜索" value={query} onChange={event=>setQuery(event.target.value)}/></label></div>
    <div className="agent-filter-chips">{[['image','图片'],['video','视频'],['audio','音频']].map(([id,name])=><button key={id} disabled={tab==='faces'&&id!=='image'} aria-pressed={type===id} onClick={()=>setType(type===id?'all':id)}>{name}</button>)}</div>
    <div className="agent-source-tabs">{[['all','全部'],['upload','我上传的'],['generated','AI生成的']].map(([id,name])=><button key={id} aria-pressed={source===id} onClick={()=>setSource(id)}>{name}</button>)}</div>
    {error&&<p className="agent-error" role="alert">{error}</p>}
    <div className="agent-picker-grid"><div className="agent-upload-tile"><button className="agent-upload-main" disabled={busy||recording} onClick={()=>fileInput.current?.click()}>{busy?<LoaderCircle className="agent-spin" size={27}/>:<Plus size={27}/>}<strong>{busy?'上传中':'上传素材'}</strong><small>{tab==='faces'?'人物图片':'图片 / 视频 / 音频'}</small></button><div><button disabled={busy||recording} onClick={()=>fileInput.current?.click()}>上传文件</button><button disabled={busy||tab==='faces'} onClick={()=>void record()}>{recording?'停止录音':'录音'}</button></div></div>
      {available.map(asset=><button key={asset.id} className={'agent-material-tile '+(chosen.includes(asset.id)?'selected':'')} aria-label={`选择 ${asset.name}`} aria-pressed={chosen.includes(asset.id)} onClick={()=>toggle(asset.id)}><div className="agent-material-preview"><MediaPreview asset={asset}/><span className="agent-selection-box">{chosen.includes(asset.id)&&<Check size={12}/>}</span>{asset.duration&&<small>{formatDuration(asset.duration)}</small>}</div><strong title={asset.name}>{asset.name}</strong><small>{assetAlias(asset,assets)} · {formatBytes(asset.size)}</small></button>)}
      {!available.length&&(query||library||source!=='all')&&<p className="agent-no-material">没有符合筛选条件的素材。</p>}
    </div></div>
    <footer><label><input type="checkbox" aria-label="全选当前筛选素材" disabled={!available.length||busy||recording} checked={!!available.length&&available.every(asset=>chosen.includes(asset.id))} onChange={event=>{if(!event.target.checked)setChosen(chosen.filter(id=>!available.some(asset=>asset.id===id)));else{const ids=[...new Set([...chosen,...available.map(asset=>asset.id)])];if(ids.length>50)setError('全选后超过 50 项，请缩小筛选范围。');else setChosen(ids);}}}/>全选</label><button disabled={busy||recording} onClick={onClose}>取消</button><button className="agent-dark" disabled={!chosen.length||busy||recording} onClick={()=>onSelect(chosen)}>确认选择</button></footer>
    <input ref={fileInput} type="file" hidden multiple accept={tab==='faces'?'image/png,image/jpeg,image/webp':'image/png,image/jpeg,image/webp,.mp4,.mov,.avi,.webm,.mp3,.wav,.m4a'} onChange={event=>void upload(Array.from(event.target.files||[]))}/>
  </section></div>;
}

export default function AgentWorkspace() {
  const [records,setRecords] = useState<WorkspaceRecord[]>([]); const [activeId,setActiveId] = useState(''); const [newData,setNewData] = useState(initialDraft); const [assets,setAssets] = useState<Asset[]>([]); const [libraries,setLibraries] = useState<WorkspaceRecord[]>([]); const [tasks,setTasks] = useState<CreativeTask[]>([]); const [loading,setLoading] = useState(true); const [submitting,setSubmitting] = useState(false); const [error,setError] = useState(''); const [notice,setNotice] = useState(''); const [historyOpen,setHistoryOpen] = useState(true); const [mobileHistory,setMobileHistory] = useState(false); const [picker,setPicker] = useState(false); const [toolMenu,setToolMenu] = useState(false); const [settingsOpen,setSettingsOpen] = useState(false); const [mention,setMention] = useState<string|null>(null); const [speechContext,setSpeechContext] = useState(0);
  const recordsRef=useRef(records); const activeRef=useRef(activeId); const newRef=useRef(newData); const tasksRef=useRef(tasks); const saveQueue=useRef<Promise<unknown>>(Promise.resolve()); const saveTimer=useRef<ReturnType<typeof setTimeout>|null>(null); const mounted=useRef(true); const textarea=useRef<HTMLTextAreaElement>(null); const messagesEnd=useRef<HTMLDivElement>(null); const busyRef=useRef(false);
  const commitRecords=(next: WorkspaceRecord[])=>{recordsRef.current=next;setRecords(next);};
  const commitTasks=(next:CreativeTask[])=>{tasksRef.current=next;setTasks(next);};
  const currentData=()=>activeRef.current?chatData(recordsRef.current.find(item=>item.id===activeRef.current)?.data):newRef.current;
  const writeRecord=(id:string,data:ChatData)=>{
    const title=(data.messages.find(message=>message.role==='user')?.content||data.draft||'新对话').slice(0,36);
    saveQueue.current=saveQueue.current.catch(()=>{}).then(async()=>{const result=await workspaceApi.save('chat',id,{title,data});if(mounted.current)commitRecords(recordsRef.current.map(item=>item.id===id?{...item,title:result.title,updatedAt:result.updatedAt}:item));}).catch(reason=>{if(mounted.current)setError('对话保存失败：'+errorText(reason));throw reason;});
    // Consume errors in background saves; the original queue still rejects so a send can stop before requesting AI.
    void saveQueue.current.catch(()=>{}); return saveQueue.current;
  };
  const editData=(data:ChatData,save=true)=>{
    const id=activeRef.current;
    if(id){commitRecords(recordsRef.current.map(item=>item.id===id?{...item,data}:item));if(save){if(saveTimer.current)clearTimeout(saveTimer.current);saveTimer.current=setTimeout(()=>{saveTimer.current=null;const latest=recordsRef.current.find(item=>item.id===id);if(latest)void writeRecord(id,chatData(latest.data)).catch(()=>{});},450);}}
    else {newRef.current=data;setNewData(data);try{localStorage.setItem(workspaceStorageKey('agent.newDraft'),JSON.stringify(data));}catch{setError('浏览器草稿保存失败，请发送后保存在本地对话库。');}}
  };
  const flush=async()=>{if(saveTimer.current){clearTimeout(saveTimer.current);saveTimer.current=null;if(activeRef.current)await writeRecord(activeRef.current,currentData());}await saveQueue.current;};
  const selectRecord=async(id:string)=>{if(busyRef.current)return;try{await flush();setSpeechContext(value=>value+1);activeRef.current=id;setActiveId(id);sessionStorage.setItem(workspaceStorageKey('agent.activeChat'),id);setMobileHistory(false);setMention(null);setError('');}catch{ /* Keep the current conversation if it has not been saved. */ }};
  const newChat=async()=>{if(busyRef.current)return;try{await flush();setSpeechContext(value=>value+1);activeRef.current='';setActiveId('');sessionStorage.removeItem(workspaceStorageKey('agent.activeChat'));editData(emptyData());setMobileHistory(false);setError('');setMention(null);textarea.current?.focus();}catch{ /* Surface the save error before changing records. */ }};
  const applyTasks=async(next:CreativeTask[])=>{
    commitTasks(next);
    const added=next.flatMap(task=>task.outputs||[]).filter(asset=>!assets.some(item=>item.id===asset.id));if(added.length)setAssets(old=>[...added,...old.filter(item=>!added.some(asset=>asset.id===item.id))]);
    for(const record of [...recordsRef.current]){
      const data=chatData(record.data);let changed=false;
      for(const taskId of data.taskIds){const task=next.find(item=>item.id===taskId);if(task?.status==='succeeded'&&task.text&&!data.messages.some(message=>message.role==='assistant'&&message.taskId===taskId)){data.messages.push({id:`task-${taskId}`,role:'assistant',content:task.text,assetIds:(task.outputs||[]).map(asset=>asset.id),taskId,createdAt:task.updatedAt});changed=true;}}
      if(changed){commitRecords(recordsRef.current.map(item=>item.id===record.id?{...item,data}:item));await writeRecord(record.id,data).catch(()=>{});}
    }
  };
  useEffect(()=>{
    mounted.current=true;let alive=true;
    void Promise.all([workspaceApi.records('chat'),api.assets(),workspaceApi.tasks(),workspaceApi.records('library')]).then(([chats,materials,jobs,libs])=>{
      if(!alive)return;const checked=chats.map(item=>({...item,data:chatData(item.data)}));commitRecords(checked);setAssets(materials);setLibraries(libs);commitTasks(jobs);
      const saved=sessionStorage.getItem(workspaceStorageKey('agent.activeChat'));if(saved&&checked.some(item=>item.id===saved)&&!newRef.current.draft&&!newRef.current.attachmentIds.length){activeRef.current=saved;setActiveId(saved);}void applyTasks(jobs);
    }).catch(reason=>{if(alive)setError('读取工作区失败：'+errorText(reason));}).finally(()=>{if(alive)setLoading(false);});
    return()=>{alive=false;mounted.current=false;if(saveTimer.current){clearTimeout(saveTimer.current);saveTimer.current=null;const id=activeRef.current;if(id)void writeRecord(id,currentData()).catch(()=>{});}};
  },[]);
  useEffect(()=>{
    if(loading)return;let stopped=false;let pending=false;
    const refresh=async()=>{if(pending||stopped||busyRef.current)return;const linked=new Set(recordsRef.current.flatMap(record=>chatData(record.data).taskIds));if(!tasksRef.current.some(task=>linked.has(task.id)&&activeTask(task)))return;pending=true;try{const next=await workspaceApi.tasks();if(!stopped)await applyTasks(next);}catch(reason){if(!stopped)setError('读取任务进度失败：'+errorText(reason));}finally{pending=false;}};
    const timer=setInterval(()=>void refresh(),1200);return()=>{stopped=true;clearInterval(timer);};
  },[loading]);
  const data=activeId?chatData(records.find(item=>item.id===activeId)?.data):newData;
  const relatedTasks=data.taskIds.map(id=>tasks.find(task=>task.id===id)).filter((task):task is CreativeTask=>!!task);
  const running=relatedTasks.find(task=>activeTask(task));
  const currentAttachments=data.attachmentIds.map(id=>assets.find(asset=>asset.id===id)).filter((asset):asset is Asset=>!!asset&&!asset.archived);
  useEffect(()=>{messagesEnd.current?.scrollIntoView({block:'end'});},[activeId,data.messages.length,relatedTasks.filter(task=>task.status==='succeeded').length]);
  useEffect(()=>{if(!notice)return;const timer=setTimeout(()=>setNotice(''),3000);return()=>clearTimeout(timer);},[notice]);
  const send=async()=>{
    if(busyRef.current||running||loading||!data.draft.trim())return;
    const snapshot=currentData();const prompt=snapshot.draft.trim();const selected=snapshot.attachmentIds.map(id=>assets.find(asset=>asset.id===id));
    if(selected.some(asset=>!asset||asset.archived)){setError('有附件已不存在或已删除，请从附件列表移除后再发送。');return;}
    if(snapshot.tool==='image'&&(selected.length>9||selected.some(asset=>asset&&mediaType(asset)!=='image'))){setError('生成图片最多使用 9 张图片参考，请移除视频、音频或多余图片。');return;}
    if(snapshot.tool==='video'){const counts=selected.reduce((counts,asset)=>{if(asset)counts[mediaType(asset)]++;return counts;},{image:0,video:0,audio:0});if(selected.length>15||counts.image>9||counts.video>3||counts.audio>3){setError('生成视频最多使用 9 张图片、3 段视频、3 段音频，合计 15 项。');return;}if(counts.audio&&!counts.image&&!counts.video){setError('音频参考需同时选择图片或视频。');return;}}
    busyRef.current=true;setSubmitting(true);setError('');setToolMenu(false);setSettingsOpen(false);
    try{
      await flush();let id=activeRef.current;
      const user:Message={id:crypto.randomUUID(),role:'user',content:prompt,assetIds:[...snapshot.attachmentIds],createdAt:new Date().toISOString()};
      const next:ChatData={...snapshot,messages:[...snapshot.messages,user],draft:'',attachmentIds:[]};
      if(!id){const created=await workspaceApi.create('chat',{title:prompt.slice(0,36),data:next});id=created.id;commitRecords([{...created,data:next},...recordsRef.current]);activeRef.current=id;setActiveId(id);sessionStorage.setItem(workspaceStorageKey('agent.activeChat'),id);newRef.current=emptyData();setNewData(newRef.current);localStorage.removeItem(workspaceStorageKey('agent.newDraft'));}
      else {editData(next,false);await writeRecord(id,next);}
      // Plain Send always requests text. Image/video requests require the explicitly selected generation mode.
      const history=next.messages.slice(-30).map(message=>({role:message.role,content:message.content,assetIds:message.assetIds.filter(assetId=>assets.some(asset=>asset.id===assetId&&!asset.archived))}));
      const task=await workspaceApi.generate({tool:snapshot.tool,prompt,assetIds:user.assetIds,settings:snapshot.settings,...(['chat','director'].includes(snapshot.tool)?{messages:history}:{})});
      commitTasks([task,...tasksRef.current.filter(item=>item.id!==task.id)]);
      const updated={...chatData(recordsRef.current.find(item=>item.id===id)?.data),taskIds:[...next.taskIds,task.id],messages:next.messages.map(message=>message.id===user.id?{...message,taskId:task.id}:message)};
      commitRecords(recordsRef.current.map(item=>item.id===id?{...item,data:updated}:item));await writeRecord(id,updated);
      textarea.current?.focus();
    }catch(reason){setError(errorText(reason)+' 请求不会自动重发；如提交结果未知，可刷新工作区核对任务。');}
    finally{busyRef.current=false;setSubmitting(false);}
  };
  const cancel=async(task:CreativeTask)=>{try{const updated=await workspaceApi.cancel(task.id);commitTasks(tasksRef.current.map(item=>item.id===updated.id?updated:item));setNotice('已停止本地等待，原任务记录保留。');}catch(reason){setError(errorText(reason));}};
  const retry=async(task:CreativeTask)=>{
    if(busyRef.current||running)return;busyRef.current=true;setSubmitting(true);setError('');
    try{await flush();const id=activeRef.current;const next=await workspaceApi.retry(task.id);commitTasks([next,...tasksRef.current]);const before=currentData();const updated={...before,taskIds:[...before.taskIds,next.id],messages:[...before.messages,{id:crypto.randomUUID(),role:'user' as const,content:task.prompt,assetIds:task.assetIds,taskId:next.id,createdAt:new Date().toISOString()}]};commitRecords(recordsRef.current.map(item=>item.id===id?{...item,data:updated}:item));await writeRecord(id,updated);}catch(reason){setError(errorText(reason));}finally{busyRef.current=false;setSubmitting(false);}
  };
  const deleteChat=async(record:WorkspaceRecord)=>{if(busyRef.current)return;try{await flush();await workspaceApi.archive('chat',record.id);commitRecords(recordsRef.current.filter(item=>item.id!==record.id));if(activeRef.current===record.id){activeRef.current='';setActiveId('');sessionStorage.removeItem(workspaceStorageKey('agent.activeChat'));}setNotice('已删除对话历史，生成素材仍可在资产库使用。');}catch(reason){setError(errorText(reason));}};
  const referenceOutput=(asset:Asset)=>{const before=currentData();if(before.attachmentIds.includes(asset.id))return;if(before.attachmentIds.length>=50){setError('参考素材最多 50 项。');return;}editData({...before,attachmentIds:[...before.attachmentIds,asset.id]});textarea.current?.focus();};
  const useText=(content:string,tool:Tool)=>{editData({...currentData(),draft:content.slice(0,16000),tool});textarea.current?.focus();};
  const copy=async(content:string)=>{try{await navigator.clipboard.writeText(content);setNotice('已复制文字。');}catch{setError('复制失败，请选择文字后手动复制。');}};
  const mentionAssets=mention===null?[]:assets.filter(asset=>!asset.archived&&(asset.name+assetAlias(asset,assets)).toLowerCase().includes(mention.toLowerCase())).slice(0,8);
  const addMention=(asset:Asset)=>{const before=currentData();if(!before.attachmentIds.includes(asset.id)&&before.attachmentIds.length>=50){setError('参考素材最多 50 项。');return;}const position=textarea.current?.selectionStart??before.draft.length;const left=before.draft.slice(0,position).replace(/@[^@\s]*$/,assetAlias(asset,assets)+' ');editData({...before,draft:left+before.draft.slice(position),attachmentIds:[...new Set([...before.attachmentIds,asset.id])]});setMention(null);textarea.current?.focus();};
  const renderTask=(task:CreativeTask)=>task.mode==='mock'?<p className="agent-error" role="alert" key={task.id}>此历史记录不能作为正式生成结果使用。</p>:<div className="agent-task" key={task.id} data-task-status={task.status}>
    {activeTask(task)?<><div className="agent-task-stage"><LoaderCircle size={15} className="agent-spin"/><span>{task.stage||`${toolNames[task.tool as Tool]||'任务'}处理中`}</span><button onClick={()=>void cancel(task)}>停止</button></div><progress max={100} value={task.progress??undefined}/><small>{typeof task.progress==='number'?`${Math.round(task.progress)}%`:'处理中'}</small></>:task.status==='failed'||task.status==='cancelled'?<><p className={task.status==='failed'?'agent-error':''}>{task.status==='failed'?task.error||'任务失败': '任务已停止'}</p>{task.recovery?.code==='AMBIGUOUS_UPSTREAM_SUBMISSION'&&task.recovery.reason&&!task.error?.includes(task.recovery.reason)&&<p className="agent-mode-note">{task.recovery.reason}</p>}<button className="agent-retry" disabled={submitting||!!running||task.recovery?.code==='AMBIGUOUS_UPSTREAM_SUBMISSION'} onClick={()=>void retry(task)}>{task.tool==='chat'||task.tool==='director'?'重新请求':'重新生成'}<small>新建任务</small></button></>:!task.text&&!task.outputs.length?<p>任务已结束。</p>:null}
    {task.outputs.length>0&&<div className="agent-output-grid">{task.outputs.map(asset=><figure key={asset.id}><MediaPreview asset={asset} controls/><figcaption><span>{asset.alias||asset.name}</span><a href={asset.url} download={asset.name} aria-label={`下载 ${asset.name}`}><Download size={15}/></a><button aria-label={`将 ${asset.name} 用作参考`} onClick={()=>referenceOutput(asset)}><Plus size={15}/></button></figcaption></figure>)}</div>}
    {Array.isArray(task.metadata?.notes)&&task.metadata.notes.map((note:string,index:number)=><small className="agent-mode-note" key={index}>{note}</small>)}
  </div>;
  return <div className={'agent-workspace '+(!historyOpen?'agent-history-collapsed ':'')+(mobileHistory?'agent-mobile-history-open':'')}>
    <aside className="agent-history"><header><h2>历史对话</h2><button aria-label="收起历史对话" onClick={()=>{setHistoryOpen(false);setMobileHistory(false);}}><PanelLeftClose size={17}/></button></header><button className="agent-new-chat" disabled={submitting} onClick={()=>void newChat()}><Plus size={16}/>新对话</button><div className="agent-history-list">{records.map(record=><div key={record.id} className={record.id===activeId?'selected':''}><button disabled={submitting} onClick={()=>void selectRecord(record.id)} title={record.title}>{record.title}</button><button aria-label={`删除对话 ${record.title}`} title={chatData(record.data).taskIds.some(id=>activeTask(tasks.find(task=>task.id===id)))?'任务完成或停止后可删除对话':'删除历史'} disabled={submitting||chatData(record.data).taskIds.some(id=>activeTask(tasks.find(task=>task.id===id)))} onClick={()=>void deleteChat(record)}><Trash2 size={14}/></button></div>)}</div></aside>
    {mobileHistory&&<button className="agent-history-shade" aria-label="关闭历史对话" onClick={()=>setMobileHistory(false)}/>}
    <section className="agent-conversation" aria-label="AI 对话"><button className="agent-history-toggle" aria-label="展开历史对话" onClick={()=>{setHistoryOpen(true);setMobileHistory(true);}}><History size={18}/></button>
      <div className="agent-messages" role="log" aria-label="对话内容" aria-live="polite"><div className="agent-message-column">{data.messages.map(message=>{
        const task=tasks.find(item=>item.id===message.taskId);const attachments=message.assetIds.map(id=>assets.find(asset=>asset.id===id)).filter((asset):asset is Asset=>!!asset);
        return <article key={message.id} className={'agent-message '+message.role}><div className="agent-message-body"><div className="agent-message-text">{message.content}</div>{attachments.length>0&&message.role==='user'&&<div className="agent-message-attachments">{attachments.map(asset=><span key={asset.id}><MediaPreview asset={asset}/><span>{assetAlias(asset,assets)}</span></span>)}</div>}</div>{message.role==='assistant'&&<div className="agent-message-actions"><button aria-label="复制回答" onClick={()=>void copy(message.content)}><Copy size={14}/></button><button onClick={()=>useText(message.content,'image')}>用于图片</button><button onClick={()=>useText(message.content,'video')}>用于视频</button></div>}{message.role==='user'&&task&&renderTask(task)}</article>;
      })}{loading&&<p className="agent-loading"><LoaderCircle className="agent-spin" size={15}/>正在读取对话</p>}<div ref={messagesEnd}/></div></div>
      <div className="agent-composer-area">{error&&<div className="agent-error-banner" role="alert"><span>{error}</span><button aria-label="关闭提示" onClick={()=>setError('')}><X size={14}/></button></div>}
        <div className={'agent-composer '+(currentAttachments.length?'has-attachments':'')}><div className="agent-add-slot"><button aria-label="添加参考素材" disabled={loading||submitting||!!running} onClick={()=>setPicker(true)}><Plus size={22}/></button></div>
          <div className="agent-composer-content">{data.attachmentIds.length>0&&<div className="agent-attachment-list">{data.attachmentIds.map(id=>{const asset=assets.find(item=>item.id===id);return <div key={id} className="agent-attachment-chip">{asset?<MediaPreview asset={asset}/>:<ImageIcon size={14}/>}<span title={asset?.name}>{asset&&!asset.archived?assetAlias(asset,assets):'素材已删除'}</span><button disabled={submitting||!!running} aria-label={`移除 ${asset?.name||'附件'}`} onClick={()=>editData({...currentData(),attachmentIds:currentData().attachmentIds.filter(item=>item!==id)})}><X size={12}/></button></div>;})}</div>}
            <textarea ref={textarea} aria-label="输入对话内容" placeholder="结合参考、输入文字或 @ 主体，说说今天想做什么。" value={data.draft} maxLength={16000} disabled={loading||submitting||!!running} onChange={event=>{editData({...currentData(),draft:event.target.value});const at=event.target.value.slice(0,event.target.selectionStart).match(/@([^@\s]*)$/);setMention(at?at[1]:null);}} onKeyDown={event=>{if(event.key==='Escape'){setMention(null);setToolMenu(false);setSettingsOpen(false);}if(event.key==='Enter'&&!event.shiftKey&&!event.nativeEvent.isComposing){event.preventDefault();if(mention!==null&&mentionAssets[0])addMention(mentionAssets[0]);else if(data.tool==='chat')void send();}}}/>
            {mention!==null&&<div className="agent-mention-menu" role="listbox" aria-label="选择提及素材">{mentionAssets.map(asset=><button key={asset.id} role="option" aria-selected={data.attachmentIds.includes(asset.id)} onClick={()=>addMention(asset)}><MediaPreview asset={asset}/><span>{assetAlias(asset,assets)}<small>{asset.name}</small></span></button>)}{!mentionAssets.length&&<p>没有匹配素材，可使用左侧按钮上传。</p>}</div>}
          </div>
          <div className="agent-composer-footer"><div className="agent-tool-control"><button className={data.tool==='chat'?'agent-tool-button':'agent-tool-button selected'} aria-expanded={toolMenu} aria-label="选择创作方式" disabled={submitting||!!running} onClick={()=>{setToolMenu(!toolMenu);setSettingsOpen(false);}}>{data.tool==='chat'?'创作方式':toolNames[data.tool]}<ChevronDown size={12}/></button>{toolMenu&&<div className="agent-tool-menu" role="menu">{tools.map(tool=>{const Icon=toolIcons[tool];return <button key={tool} role="menuitem" onClick={()=>{editData({...currentData(),tool});setToolMenu(false);}}><Icon size={16}/>{toolNames[tool]}{data.tool===tool&&<Check size={14}/>}</button>;})}<small>选择方式后，由发送按钮开始任务。</small></div>}</div>
            {data.tool!=='chat'&&<button aria-label="生成设置" className="agent-settings-button" aria-expanded={settingsOpen} disabled={submitting||!!running} onClick={()=>{setSettingsOpen(!settingsOpen);setToolMenu(false);}}><SlidersHorizontal size={15}/></button>}
            <span className="agent-task-count">{data.taskIds.length?`已创建 ${data.taskIds.length} 个任务`:'本地工作区'}</span><SpeechPromptInput buttonClassName="agent-voice" disabled={loading||submitting||!!running} contextKey={activeId+':'+speechContext} onText={text=>editData({...currentData(),draft:(currentData().draft+text).slice(0,16000)})}/>
            {running?<button className="agent-send" aria-label="停止当前任务" onClick={()=>void cancel(running)}><Square size={14} fill="currentColor"/></button>:<button className={'agent-send '+(data.tool!=='chat'?'agent-generate-send':'')} aria-label={data.tool==='chat'?'发送':toolNames[data.tool]} disabled={loading||submitting||!data.draft.trim()} onClick={()=>void send()}>{submitting?<LoaderCircle size={17} className="agent-spin"/>:data.tool==='chat'?<ArrowUp size={21}/>:<><span>{toolNames[data.tool]}</span><ArrowUp size={16}/></>}</button>}
          </div>
          {settingsOpen&&<div className="agent-settings"><h3>生成设置</h3><label>画面比例<select value={data.settings.ratio} onChange={event=>editData({...currentData(),settings:{...data.settings,ratio:event.target.value}})}>{['9:16','16:9','1:1','3:4','4:3','21:9'].map(ratio=><option key={ratio}>{ratio}</option>)}</select></label>{data.tool==='image'?<label>图片分辨率<select value={data.settings.imageResolution} onChange={event=>editData({...currentData(),settings:{...data.settings,imageResolution:event.target.value}})}>{['1k','2k','4k'].map(value=><option key={value}>{value}</option>)}</select></label>:<><label>时长（秒）<input type="number" min={4} max={['1080p','2K'].includes(data.settings.resolution)?15:30} value={data.settings.duration} onChange={event=>editData({...currentData(),settings:{...data.settings,duration:Number(event.target.value)}})}/></label>{data.tool==='video'&&<><label>视频分辨率<select value={data.settings.resolution} onChange={event=>editData({...currentData(),settings:{...data.settings,resolution:event.target.value,duration:['1080p','2K'].includes(event.target.value)?Math.min(15,data.settings.duration):data.settings.duration}})}>{['480p','768P','1080p','2K'].map(value=><option key={value}>{value}</option>)}</select></label><label className="agent-audio-setting"><input type="checkbox" checked={data.settings.audio} onChange={event=>editData({...currentData(),settings:{...data.settings,audio:event.target.checked}})}/>生成音频</label></>}</>}<p>图片与视频仅在点击对应生成按钮后提交。</p></div>}
        </div><p className="agent-disclaimer">AI 是一款 AI 工具，其回答未必正确无误。{currentAttachments.length&&['chat','director'].includes(data.tool)?' 当前文字通道只提供素材名称，不识别媒体内容。':''}</p>
      </div>
    </section>{picker&&<MaterialPicker assets={assets} libraries={libraries} selected={data.attachmentIds.filter(id=>assets.some(asset=>asset.id===id&&!asset.archived))} onClose={()=>setPicker(false)} onSelect={ids=>{editData({...currentData(),attachmentIds:ids});setPicker(false);textarea.current?.focus();}} onUploaded={added=>setAssets(old=>[...added,...old.filter(asset=>!added.some(item=>item.id===asset.id))])}/>}{notice&&<div className="agent-toast" role="status">{notice}</div>}
  </div>;
}
