import { useEffect, useRef, useState } from 'react';
import { AudioLines, Check, FolderOpen, LoaderCircle, Plus, Search, Upload, UserRound, X } from 'lucide-react';
import type { Asset, AssetKind } from '../shared/types';
import { api } from './api';
import { inspectAudio, inspectImage, inspectVideo, validateMediaFile } from './media';
import { workspaceApi, type WorkspaceRecord } from './workspace-api';
import { assetSource } from './asset-tools';
import { roleReferences } from './RoleSelector';
import RoleAudioRecorder from './RoleAudioRecorder';
import AssetsWorkspace from './AssetsWorkspace';
import MediaThumbnail from './MediaThumbnail';
import { uploadAssetBatch, batchUploadFailureMessage } from './asset-batch-upload.mjs';
import './asset-picker.css';

export type AssetPickerAccept = 'all' | 'image' | 'video' | 'audio' | 'media';
export type AssetPickerTab = 'assets' | 'roles' | 'faces';
export interface AssetPickerProps {
  assets: Asset[];
  onSelect: (chosen: Asset[], roleIds?: string[]) => void | Promise<void>;
  onClose: () => void;
  onUploaded?: (uploaded: Asset[]) => void;
  accept?: AssetPickerAccept;
  multiple?: boolean;
  maxSelection?: number;
  allowEmptySelection?: boolean;
  title?: string;
  description?: string;
  initialSelectedIds?: string[];
  initialRoleIds?: string[];
  initialTab?: AssetPickerTab;
  uploadKind?: Extract<AssetKind, 'image' | 'product' | 'person' | 'background'>;
}
interface FaceReference { id: string; name: string; category: string; url: string; mime: string; width: number; height: number; }
const ROLE_CATEGORIES = ['全部','我的角色','都市蓝领','新锐白领','小镇青年','Z世代','都市银发','资深中产','小镇中老年','精致妈妈'];
const kindOf = (asset: Pick<Asset, 'mime'>): 'image' | 'video' | 'audio' => asset.mime.startsWith('video/') ? 'video' : asset.mime.startsWith('audio/') ? 'audio' : 'image';
const accepts = (asset: Pick<Asset, 'mime'>, accept: AssetPickerAccept) => accept === 'all' || (accept === 'media' ? ['video','audio'].includes(kindOf(asset)) : kindOf(asset) === accept);
const uniqueAssets = (assets: Asset[]) => [...new Map(assets.map(asset => [asset.id,asset])).values()];
const imageIds = (role: WorkspaceRecord): string[] => Array.isArray(role.data.imageIds) ? role.data.imageIds.filter((id: unknown): id is string => typeof id === 'string' && !!id) : [];
const dateLabel=(value:string)=>{const date=new Date(value);return Number.isNaN(date.getTime())?'':date.toLocaleDateString('zh-CN',{month:'2-digit',day:'2-digit'});};
const mediaLabel=(asset:Asset)=>asset.width&&asset.height?`${asset.width}x${asset.height}`:asset.duration?`${Math.round(asset.duration)}s`:'';
function faceEntry(value: unknown): value is FaceReference {
  const entry = value as FaceReference;
  return !!entry && typeof entry.id === 'string' && typeof entry.name === 'string' && typeof entry.category === 'string' && typeof entry.url === 'string' && /^\/source\/face-library\/[A-Za-z0-9_-]+\.(?:png|jpg|jpeg|webp)$/.test(entry.url) && ['image/png','image/jpeg','image/webp'].includes(entry.mime);
}
async function uploadLocal(file: File, forceKind?: AssetKind) {
  const kind = forceKind || (file.type.startsWith('video/') || /\.(mp4|mov|avi|webm)$/i.test(file.name) ? 'reference' : file.type.startsWith('audio/') || /\.(mp3|wav|m4a|ogg|aac)$/i.test(file.name) ? 'audio' : 'image');
  validateMediaFile(kind,file);
  const metadata = kind === 'reference' ? await inspectVideo(file) : kind === 'audio' ? await inspectAudio(file) : await inspectImage(file);
  return api.upload(file,kind,metadata);
}
function Preview({asset}:{asset:Asset}) {
  return kindOf(asset) === 'video' ? <MediaThumbnail asset={asset} style={{width:'100%',height:'100%',borderRadius:'inherit'}}/> : kindOf(asset) === 'audio' ? <AudioLines size={32}/> : <img src={asset.url} alt="" loading="lazy"/>;
}

export function AssetPicker({assets,onSelect,onClose,onUploaded,accept='all',multiple=true,maxSelection=12,allowEmptySelection=false,title,description,initialSelectedIds=[],initialRoleIds=[],initialTab='assets',uploadKind}:AssetPickerProps) {
  const limit = multiple ? Number.isInteger(maxSelection) && maxSelection > 0 ? maxSelection : 12 : 1;
  const allowPeople = accept === 'all' || accept === 'image';
  const [tab,setTab] = useState<AssetPickerTab>(allowPeople ? initialTab : 'assets');
  const [query,setQuery] = useState(''),[source,setSource] = useState('all'),[library,setLibrary] = useState(''),[type,setType] = useState('all'),[roleCategory,setRoleCategory] = useState('全部'),[faceCategory,setFaceCategory] = useState('');
  const [chosen,setChosen] = useState<string[]>([...new Set(initialSelectedIds)]),[chosenRoleIds,setChosenRoleIds] = useState<string[]>(multiple ? [...new Set(initialRoleIds)] : []);
  const [savedAssets,setSavedAssets] = useState<Asset[]>(assets),[uploaded,setUploaded] = useState<Asset[]>([]),[roles,setRoles] = useState<WorkspaceRecord[]>([]),[libraries,setLibraries] = useState<WorkspaceRecord[]>([]),[faces,setFaces] = useState<FaceReference[]>([]),[faceCategories,setFaceCategories] = useState<string[]>([]);
  const [faceAssets,setFaceAssets] = useState<Record<string,string>>({}),[busy,setBusy] = useState(false),[recordingBusy,setRecordingBusy] = useState(false),[error,setError] = useState(''),[loading,setLoading] = useState(true),[faceLoading,setFaceLoading] = useState(true),[recorder,setRecorder] = useState(false),[roleMethod,setRoleMethod] = useState<'image'|'video'|'camera'|null|undefined>(undefined);
  const [assetsLoading,setAssetsLoading] = useState(true),[assetsError,setAssetsError] = useState('');
  const input = useRef<HTMLInputElement>(null),dialog = useRef<HTMLElement>(null),chosenRef = useRef(chosen),allRef = useRef<Asset[]>([]),mounted = useRef(true),confirming = useRef(false),faceImports = useRef(new Map<string,Promise<Asset>>());
  const assetRequest = useRef(0),directoryRequest = useRef(0),publishVersion = useRef(0),publishedVersions = useRef(new Map<string,number>()),uploadedRef = useRef(uploaded);
  const all = uniqueAssets([...savedAssets,...uploaded]); allRef.current=all; chosenRef.current=chosen; uploadedRef.current=uploaded;
  const working = busy || recordingBusy;
  const heading = title || (accept === 'image' ? '添加图片' : accept === 'video' ? '添加视频' : accept === 'audio' ? '添加音频' : '添加素材');
  const selected = chosen.map(id=>all.find(asset=>asset.id===id)).filter((asset):asset is Asset=>!!asset&&!asset.archived&&accepts(asset,accept));
  const unavailableChosen = chosen.filter(id=>!selected.some(asset=>asset.id===id));
  const available = all.filter(asset=>!asset.archived&&accepts(asset,accept)&&(type==='all'||kindOf(asset)===type)&&(!library||asset.libraryId===library)&&asset.name.toLowerCase().includes(query.toLowerCase())&&(source==='all'||assetSource(asset)===source));
  const visibleRoles = roles.filter(role=>!role.archived&&role.title.toLowerCase().includes(query.toLowerCase())&&(roleCategory==='全部'||roleCategory==='我的角色'||role.data.category===roleCategory));
  const visibleFaces = faces.filter(entry=>(!faceCategory||entry.category===faceCategory)&&entry.name.toLowerCase().includes(query.toLowerCase()));
  const localFaces = all.filter(asset=>!asset.archived&&kindOf(asset)==='image'&&(asset.kind==='person'||libraries.some(item=>item.id===asset.libraryId&&item.data.libraryType==='human'))&&asset.name.toLowerCase().includes(query.toLowerCase()));
  async function refreshDirectories() {
    const request=++directoryRequest.current;
    const results = await Promise.allSettled([workspaceApi.records('library'),workspaceApi.records('role')]);
    if(!mounted.current||request!==directoryRequest.current)return;
    if(results[0].status==='fulfilled')setLibraries(results[0].value.filter(item=>!item.archived));
    if(results[1].status==='fulfilled')setRoles(results[1].value.filter(item=>!item.archived));
    const failed=results.find(result=>result.status==='rejected');if(failed?.status==='rejected')setError(failed.reason instanceof Error?failed.reason.message:'资产目录暂时无法读取');
    setLoading(false);
  }
  async function refreshSavedAssets() {
    const request=++assetRequest.current,version=publishVersion.current;
    setAssetsLoading(true);setAssetsError('');
    try {
      const next=await api.assets();
      if(!mounted.current||request!==assetRequest.current)return;
      // The server is authoritative for renamed, archived and removed files.
      // Only uploads completed after this GET began may be newer than its snapshot.
      const newer=uploadedRef.current.filter(asset=>(publishedVersions.current.get(asset.id)||0)>version);
      setSavedAssets(next);setUploaded(newer);uploadedRef.current=newer;
      allRef.current=uniqueAssets([...next,...newer]);
      onUploaded?.(next);
    } catch(reason) {
      if(!mounted.current||request!==assetRequest.current)return;
      setAssetsError('素材列表刷新失败：'+(reason instanceof Error?reason.message:'无法读取素材')+'。请重试后再确认选择。');
      throw reason;
    } finally {if(mounted.current&&request===assetRequest.current)setAssetsLoading(false);}
  }
  useEffect(()=>{
    mounted.current=true;void refreshDirectories();void refreshSavedAssets().catch(()=>{});const controller=new AbortController();
    if(allowPeople)void fetch('/source/face-library.json',{signal:controller.signal}).then(async response=>{if(!response.ok)throw new Error('人脸库目录暂时无法读取');const value=await response.json();if(value?.version!==1||!Array.isArray(value.items))throw new Error('人脸库目录格式无效');if(mounted.current){const entries:FaceReference[]=value.items.filter(faceEntry);setFaces(entries);setFaceCategories([...new Set<string>([...(Array.isArray(value.categories)?value.categories.filter((category:unknown):category is string=>typeof category==='string'&&!!category):[]),...entries.map(entry=>entry.category)])]);}}).catch(reason=>{if(mounted.current&&!controller.signal.aborted)setError(reason instanceof Error?reason.message:'人脸库目录暂时无法读取');}).finally(()=>{if(mounted.current)setFaceLoading(false);});else setFaceLoading(false);
    return()=>{mounted.current=false;assetRequest.current++;directoryRequest.current++;controller.abort();};
  },[]);
  useEffect(()=>{
    const previous=document.activeElement as HTMLElement|null,overflow=document.body.style.overflow;document.body.style.overflow='hidden';if(roleMethod===undefined&&!recorder)dialog.current?.focus();
    const keyboard=(event:KeyboardEvent)=>{if(roleMethod!==undefined||recorder)return;if(event.key==='Escape'&&!working)onClose();if(event.key==='Tab'&&dialog.current){const controls=[...dialog.current.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),[tabindex="0"]')],first=controls[0],last=controls.at(-1);if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}}};document.addEventListener('keydown',keyboard);
    return()=>{document.body.style.overflow=overflow;document.removeEventListener('keydown',keyboard);previous?.focus();};
  },[working,recorder,roleMethod,onClose]);
  function publish(next:Asset[]) {if(!mounted.current)return;const version=++publishVersion.current;for(const asset of next)publishedVersions.current.set(asset.id,version);const combined=uniqueAssets([...uploadedRef.current,...next]);uploadedRef.current=combined;setUploaded(combined);allRef.current=uniqueAssets([...allRef.current,...next]);onUploaded?.(next);}
  function chooseIds(ids:string[],replace=false) {
    const next=[...new Set(replace?ids:[...chosenRef.current,...ids])];
    if(next.length>limit)throw new Error(`最多选择 ${limit} 个素材，请先取消部分已选素材。`);
    chosenRef.current=next;setChosen(next);
  }
  function toggleAsset(asset:Asset) {
    setError('');if(chosenRef.current.includes(asset.id)){const next=chosenRef.current.filter(id=>id!==asset.id);chosenRef.current=next;setChosen(next);return;}
    try{chooseIds([asset.id],!multiple);}catch(reason){setError((reason as Error).message);}
  }
  function selectedRoles(ids:string[],records=roles) {
    return multiple?chosenRoleIds.filter(id=>{const role=records.find(item=>item.id===id&&!item.archived&&item.data.authorized===true),required=role?imageIds(role):[];return required.length>0&&required.every(assetId=>ids.includes(assetId)&&allRef.current.some(asset=>asset.id===assetId&&!asset.archived&&asset.mime.startsWith('image/')));}):[];
  }
  function roleBundle(role:WorkspaceRecord) {
    const required=imageIds(role),references=roleReferences(role,allRef.current,accept==='all').filter(asset=>accepts(asset,accept));
    if(role.data.authorized!==true||!required.length||!required.every(id=>references.some(asset=>asset.id===id)))throw new Error('角色尚未授权，或完整角色图片已缺失，请先更新角色档案。');
    return references;
  }
  function toggleRole(role:WorkspaceRecord) {
    setError('');try{const references=roleBundle(role);if(!multiple){chooseIds([references[0].id],true);setChosenRoleIds([]);return;}
      if(chosenRoleIds.includes(role.id)&&references.every(asset=>chosenRef.current.includes(asset.id))){const next=chosenRef.current.filter(id=>!references.some(asset=>asset.id===id));chosenRef.current=next;setChosen(next);setChosenRoleIds(list=>list.filter(id=>id!==role.id));return;}
      chooseIds(references.map(asset=>asset.id));setChosenRoleIds(list=>[...new Set([...list,role.id])]);
    }catch(reason){setError((reason as Error).message);}
  }
  const upload = async (files:File[]) => {
    if(!files.length)return;setBusy(true);setError('');
    try{
      const result=await uploadAssetBatch(files,async file=>{const mime=/\.avi$/i.test(file.name)?'video/unknown':file.type||(/\.(mp4|mov|avi|webm)$/i.test(file.name)?'video/unknown':/\.(mp3|wav|m4a|ogg|aac)$/i.test(file.name)?'audio/unknown':'image/unknown');if(!accepts({mime},accept))throw new Error('此入口不支持该素材类型');return uploadLocal(file,mime.startsWith('image/')?(uploadKind||(tab==='faces'?'person':undefined)):accept==='audio'?'audio':accept==='video'?'reference':undefined);},library?async asset=>{const moved=await workspaceApi.asset(asset.id,{libraryId:library});Object.assign(asset,moved);}:undefined);
      if(result.saved.length){publish(result.saved);const combined=[...new Set([...chosenRef.current,...result.saved.map(asset=>asset.id)])];const next=multiple?combined.slice(0,limit):[result.saved[0].id];chosenRef.current=next;setChosen(next);}
      const notes=[result.failures.length?`已保存 ${result.saved.length} 项素材；${result.failures.length} 项失败。\n`+batchUploadFailureMessage(result.failures):'',result.saved.length&&(multiple?[...new Set([...chosen,...result.saved.map(asset=>asset.id)])].length>limit:result.saved.length>1)?`已保存全部成功文件，本次最多选择 ${limit} 个。`:''].filter(Boolean);if(notes.length)setError(notes.join('\n'));
    }catch(reason){setError((reason as Error).message);}finally{setBusy(false);}
  };
  async function importFace(entry:FaceReference):Promise<Asset> {
    const existing=faceAssets[entry.id]&&allRef.current.find(asset=>asset.id===faceAssets[entry.id]&&!asset.archived);if(existing)return existing;
    const pending=faceImports.current.get(entry.id);if(pending)return pending;
    const operation=(async()=>{if(!faceEntry(entry))throw new Error('人脸库图片地址无效');const response=await fetch(entry.url);if(!response.ok)throw new Error('人脸参考图片暂时无法读取');const blob=await response.blob();if(!blob.size||blob.size>20*1024*1024)throw new Error('人脸参考图片超过上传限制');const file=new File([blob],entry.name,{type:entry.mime});validateMediaFile('person',file);const dimensions=await inspectImage(file);const asset=await api.upload(file,'person',dimensions);if(!/^[a-f0-9-]{36}$/.test(asset.id))throw new Error('人脸参考未得到有效资产ID');publish([asset]);setFaceAssets(list=>({...list,[entry.id]:asset.id}));return asset;})();faceImports.current.set(entry.id,operation);
    try{return await operation;}finally{faceImports.current.delete(entry.id);}
  }
  async function chooseFace(entry:FaceReference) {
    setError('');const existing=faceAssets[entry.id]&&allRef.current.find(asset=>asset.id===faceAssets[entry.id]);if(existing){toggleAsset(existing);return;}
    if(multiple&&chosenRef.current.length>=limit){setError(`最多选择 ${limit} 个素材，请先取消部分已选素材。`);return;}
    setBusy(true);try{const asset=await importFace(entry);chooseIds([asset.id],!multiple);}catch(reason){setError((reason as Error).message);}finally{setBusy(false);}
  }
  async function selectAll() {
    setError('');try{
      if(tab==='assets'){const ids=available.map(asset=>asset.id);if(ids.length&&ids.every(id=>chosenRef.current.includes(id))){const next=chosenRef.current.filter(id=>!ids.includes(id));chosenRef.current=next;setChosen(next);}else chooseIds(ids,!multiple);}
      else if(tab==='roles'){const bundles=visibleRoles.filter(role=>role.data.authorized===true).map(role=>({role,references:roleBundle(role)}));const ids=[...new Set(bundles.flatMap(item=>item.references.map(asset=>asset.id)))];if(ids.length&&ids.every(id=>chosenRef.current.includes(id))){const next=chosenRef.current.filter(id=>!ids.includes(id));chosenRef.current=next;setChosen(next);setChosenRoleIds(list=>list.filter(id=>!bundles.some(item=>item.role.id===id)));}else{chooseIds(ids);setChosenRoleIds(list=>[...new Set([...list,...bundles.map(item=>item.role.id)])]);}}
      else{const ids=visibleFaces.map(entry=>faceAssets[entry.id]);if(ids.length&&ids.every(id=>id&&chosenRef.current.includes(id))){const next=chosenRef.current.filter(id=>!ids.includes(id));chosenRef.current=next;setChosen(next);}else{const missing=visibleFaces.filter(entry=>!faceAssets[entry.id]||!chosenRef.current.includes(faceAssets[entry.id]));if(missing.length>limit-chosenRef.current.length)throw new Error(`剩余名额不足以全选此目录，请逐项选择。`);setBusy(true);for(const entry of missing){const asset=await importFace(entry);chooseIds([asset.id]);}}}
    }catch(reason){setError((reason as Error).message);}finally{setBusy(false);}
  }
  async function confirm() {
    if(confirming.current)return;confirming.current=true;setBusy(true);setError('');
    try{if(assetsLoading||assetsError)throw new Error('请先完成素材列表刷新，再确认选择。');if(!allowEmptySelection&&!selected.length||selected.length!==chosen.length||selected.length>limit)throw new Error('所选素材已缺失、类型不符或超过上限，请重新选择。');const currentRoles=selected.length&&chosenRoleIds.length?await workspaceApi.records('role'):roles;if(!mounted.current)return;await onSelect(selected,selectedRoles(selected.map(asset=>asset.id),currentRoles));}
    catch(reason){setError(reason instanceof Error?reason.message:'素材选择未完成，请重试。');}finally{confirming.current=false;setBusy(false);}
  }
  const fileAccept=accept==='image'?'image/png,image/jpeg,image/webp,image/gif,image/avif':accept==='video'?'.mp4,.mov,.avi,.webm':accept==='audio'?'.mp3,.wav,.m4a,.ogg,.aac':accept==='media'?'.mp4,.mov,.avi,.webm,.mp3,.wav,.m4a,.ogg,.aac':'image/png,image/jpeg,image/webp,image/gif,image/avif,.mp4,.mov,.avi,.webm,.mp3,.wav,.m4a,.ogg,.aac';
  const types=accept==='all'?['image','video','audio']:accept==='media'?['video','audio']:[accept];
  const canRecord=['all','audio','media'].includes(accept);
  const allSelected=tab==='assets'?available.length>0&&available.every(asset=>chosen.includes(asset.id)):tab==='faces'?visibleFaces.length>0&&visibleFaces.every(entry=>faceAssets[entry.id]&&chosen.includes(faceAssets[entry.id])):visibleRoles.length>0&&visibleRoles.every(role=>chosenRoleIds.includes(role.id)&&imageIds(role).every(id=>chosen.includes(id)));
  return <div className="ap-backdrop" onClick={()=>{if(!working)onClose();}}><section ref={dialog} tabIndex={-1} className="ap-dialog" role="dialog" aria-modal="true" aria-label={heading} onClick={event=>event.stopPropagation()}>
    <header className="ap-header"><Upload size={17}/><h2>{heading}</h2><span className="ap-count">已选 {chosen.length}/{limit}</span><button type="button" disabled={working} aria-label="关闭素材选择器" onClick={onClose}><X size={18}/></button></header>
    {description&&<p className="ap-description">{description}</p>}
    <div className="ap-panel"><nav className="ap-tabs" aria-label="素材库类型">{([['assets','我的资产'],...(allowPeople?[['roles','角色库'],['faces','人脸库']]:[])] as [AssetPickerTab,string][]).map(([value,label])=><button type="button" key={value} className={tab===value?'active':''} aria-pressed={tab===value} disabled={working} onClick={()=>{setTab(value);setQuery('');setError('');}}>{label}</button>)}</nav>
      {tab==='roles'?<div className="ap-role-categories">{ROLE_CATEGORIES.map(category=><button key={category} className={roleCategory===category?'active':''} disabled={working} onClick={()=>setRoleCategory(category)}>{category}</button>)}</div>:<><div className="ap-search-row"><label className="ap-directory"><FolderOpen size={13}/><select aria-label={tab==='faces'?'人脸库目录':'资产库目录'} value={tab==='faces'?faceCategory:library} onChange={event=>tab==='faces'?setFaceCategory(event.target.value):setLibrary(event.target.value)}>{tab==='faces'?<><option value="">人脸库</option>{faceCategories.map(category=><option key={category}>{category}</option>)}</>:<><option value="">全部资产</option>{libraries.map(item=><option value={item.id} key={item.id}>{item.title}</option>)}</>}</select></label><label className="ap-search"><input aria-label="按文件名搜索素材" placeholder="按文件名搜索素材" value={query} onChange={event=>setQuery(event.target.value)}/><Search size={14}/></label></div>
      {tab==='assets'&&<div className="ap-filters"><div className="ap-types">{types.map(value=><button key={value} className={type===value||accept===value?'active':''} aria-pressed={type===value||accept===value} onClick={()=>setType(type===value?'all':value)}>{({image:'图片',video:'视频',audio:'音频'} as Record<string,string>)[value]}</button>)}</div><div className="ap-sources">{[['all','全部'],['upload','我上传的'],['generated','AI生成的']].map(([value,label])=><button key={value} className={source===value?'active':''} aria-pressed={source===value} onClick={()=>setSource(value)}>{label}</button>)}</div></div>}</>}
      {error&&<p className="ap-error" role="alert">{error}</p>}
      {assetsError&&<p className="ap-error" role="alert">{assetsError}<button type="button" disabled={working||assetsLoading} onClick={()=>void refreshSavedAssets().catch(()=>{})}>重新加载素材</button></p>}
      {assetsLoading&&<p className="ap-empty" role="status"><LoaderCircle className="spin" size={15}/>正在刷新素材…</p>}
      {!assetsLoading&&!assetsError&&unavailableChosen.length>0&&<p className="ap-error" role="alert">已选素材有 {unavailableChosen.length} 项已失效或类型不符。<button type="button" disabled={working} onClick={()=>{const ids=chosenRef.current.filter(id=>!unavailableChosen.includes(id));chosenRef.current=ids;setChosen(ids);setChosenRoleIds(selectedRoles(ids));}}>移除失效选择</button></p>}
      <div className="ap-grid" aria-busy={working||assetsLoading||tab==='roles'&&loading||tab==='faces'&&faceLoading}>
        {tab==='assets'&&<><div className="ap-upload-tile"><button type="button" className="ap-upload-main" disabled={working} onClick={()=>{if(input.current){input.current.value='';input.current.click();}}}><Plus size={28} strokeWidth={1.4}/><strong>上传素材</strong><span>{accept==='all'?'选择或上传图片、视频、音频，组合精彩…':accept==='media'?'选择或上传视频、音频':`选择或上传${({image:'图片',video:'视频',audio:'音频'} as Record<string,string>)[accept]}`}</span></button><div><button type="button" disabled={working} onClick={()=>{if(input.current){input.current.value='';input.current.click();}}}>上传文件</button>{canRecord&&<button type="button" disabled={working} onClick={()=>setRecorder(true)}>录音</button>}</div></div>{available.map(asset=><button type="button" className={'ap-card '+(chosen.includes(asset.id)?'selected':'')} aria-pressed={chosen.includes(asset.id)} disabled={working} key={asset.id} onClick={()=>toggleAsset(asset)}><span className="ap-preview"><Preview asset={asset}/><i>{chosen.includes(asset.id)&&<Check size={12}/>}</i>{kindOf(asset)==='audio'&&<audio controls src={asset.url} onClick={event=>event.stopPropagation()}/>}</span><strong title={asset.name}>{asset.name}</strong><small className="ap-card-meta"><time dateTime={asset.createdAt}>{dateLabel(asset.createdAt)}</time><span>{mediaLabel(asset)}</span></small></button>)}</>}
        {tab==='roles'&&<><div className="ap-create-role"><button type="button" disabled={working} onClick={()=>setRoleMethod(null)}><Plus size={27} strokeWidth={1.3}/><strong>创建角色</strong></button><strong>创建角色</strong></div>{loading?<p className="ap-empty"><LoaderCircle className="spin" size={15}/>正在加载角色库…</p>:visibleRoles.map(role=>{const required=imageIds(role),cover=all.find(asset=>asset.id===required[0]),complete=required.length>0&&required.every(id=>all.some(asset=>asset.id===id&&!asset.archived)),active=chosenRoleIds.includes(role.id)&&required.every(id=>chosen.includes(id));return <button type="button" key={role.id} className={'ap-card '+(active?'selected':'')} aria-pressed={active} disabled={working||role.data.authorized!==true||!complete} title={role.data.authorized!==true?'角色尚未确认素材授权':!complete?'完整角色图片已缺失':role.title} onClick={()=>toggleRole(role)}><span className="ap-preview">{cover?<img src={cover.url} alt="" loading="lazy"/>:<UserRound size={30}/>}<i>{active&&<Check size={12}/>}</i></span><strong>{role.title}</strong><small>{role.data.authorized!==true?'未授权':!complete?'参考图片缺失':`${required.length} 张角色图片`}</small></button>;})}</>}
        {tab==='faces'&&(faceLoading?<p className="ap-empty"><LoaderCircle className="spin" size={15}/>正在加载人脸库目录…</p>:<>{visibleFaces.map(entry=><button type="button" className={'ap-card '+(chosen.includes(faceAssets[entry.id])?'selected':'')} aria-pressed={chosen.includes(faceAssets[entry.id])} key={entry.id} disabled={working} onClick={()=>void chooseFace(entry)}><span className="ap-preview"><img src={entry.url} alt="" loading="lazy"/><i>{chosen.includes(faceAssets[entry.id])&&<Check size={12}/>}</i></span><strong title={entry.name}>{entry.name}</strong><small className="ap-card-meta"><span>人脸素材</span><span>{entry.width&&entry.height?`${entry.width}x${entry.height}`:""}</span></small></button>)}{!visibleFaces.length&&!faceCategory&&localFaces.map(asset=><button type="button" className={'ap-card '+(chosen.includes(asset.id)?'selected':'')} key={asset.id} disabled={working} onClick={()=>toggleAsset(asset)}><span className="ap-preview"><Preview asset={asset}/><i>{chosen.includes(asset.id)&&<Check size={12}/>}</i></span><strong>{asset.name}</strong></button>)}{!visibleFaces.length&&(!!faceCategory||!localFaces.length)&&<p className="ap-empty">当前目录暂无可选素材。</p>}</>)}
      </div>
    </div>
    <footer className="ap-footer"><label><input type="checkbox" checked={allSelected} disabled={working||!multiple} onChange={()=>void selectAll()}/>全选</label><span/>{working&&<LoaderCircle size={14} className="spin"/>}<button type="button" className="ap-cancel" disabled={working} onClick={onClose}>取消</button><button type="button" className="ap-confirm" disabled={working||assetsLoading||!!assetsError||!allowEmptySelection&&!selected.length||selected.length!==chosen.length||selected.length>limit} onClick={()=>void confirm()}>确认选择{tab==='roles'?`（${selectedRoles(chosen).length}）`:''}</button></footer>
    <input ref={input} type="file" hidden multiple={multiple} accept={fileAccept} onChange={event=>void upload(Array.from(event.target.files||[]))}/>
  </section>{recorder&&<div className="ap-child-backdrop" onClick={event=>event.stopPropagation()}><section className="ap-recorder-dialog" role="dialog" aria-modal="true" aria-label="录音素材"><button type="button" className="ap-child-close" disabled={recordingBusy} aria-label="关闭录音" onClick={()=>setRecorder(false)}><X size={18}/></button><RoleAudioRecorder purpose="asset" onBusyChange={setRecordingBusy} onRecorded={asset=>{publish([asset]);try{chooseIds([asset.id],!multiple);setRecorder(false);}catch(reason){setError((reason as Error).message);}}}/></section></div>}
  {roleMethod!==undefined&&<div className="ap-embedded-host" onClick={event=>event.stopPropagation()}><AssetsWorkspace embeddedRoleMethod={roleMethod} onEmbeddedClose={()=>{setRoleMethod(undefined);void Promise.all([refreshSavedAssets(),refreshDirectories()]).catch(reason=>setError((reason as Error).message));}} onEmbeddedSaved={async()=>{await refreshSavedAssets();await refreshDirectories();setRoleMethod(undefined);setTab('roles');}}/></div>}</div>;
}
export default AssetPicker;
