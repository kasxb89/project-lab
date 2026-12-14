import { useEffect, useState } from 'react';
import { AudioLines, Check, LoaderCircle, RefreshCw, UserRound } from 'lucide-react';
import type { Asset } from '../shared/types';
import { workspaceApi, type WorkspaceRecord } from './workspace-api';
import './assets.css';

export interface RoleSelectorProps {
  assets: Asset[];
  selectedRoleIds?: string[];
  disabled?: boolean;
  includeAudio?: boolean;
  onSelect: (role: WorkspaceRecord, references: Asset[]) => void;
}

export function roleReferences(role: WorkspaceRecord, assets: Asset[], includeAudio = true): Asset[] {
  const imageIds = Array.isArray(role.data.imageIds) ? role.data.imageIds.filter((id:unknown):id is string => typeof id==='string' && !!id) : [];
  const images = imageIds.map((id:string) => assets.find(asset=>asset.id===id && !asset.archived && asset.mime.startsWith('image/'))).filter((asset:Asset|undefined):asset is Asset=>!!asset);
  const audio = includeAudio && role.data.audioId ? assets.find(asset=>asset.id===role.data.audioId && !asset.archived && asset.mime.startsWith('audio/')) : undefined;
  return [...new Map([...images,...(audio?[audio]:[])].map(asset=>[asset.id,asset])).values()];
}

export default function RoleSelector({assets,selectedRoleIds=[],disabled=false,includeAudio=true,onSelect}:RoleSelectorProps) {
  const [roles,setRoles]=useState<WorkspaceRecord[]>([]),[loading,setLoading]=useState(true),[error,setError]=useState(''),[revision,setRevision]=useState(0);
  useEffect(()=>{
    let active=true;setLoading(true);setError('');
    void workspaceApi.records('role').then(items=>{if(active)setRoles(items.filter(role=>!role.archived && role.data.authorized===true));}).catch(reason=>{if(active)setError((reason as Error).message);}).finally(()=>{if(active)setLoading(false);});
    return()=>{active=false;};
  },[revision]);
  return <section className="aw-role-selector" aria-label="选择已保存角色">
    <header><strong><UserRound size={14}/>角色参考</strong><button type="button" aria-label="刷新角色列表" disabled={loading||disabled} onClick={()=>setRevision(value=>value+1)}><RefreshCw size={13}/></button></header>
    {loading?<p className="aw-role-selector-message"><LoaderCircle className="spin" size={14}/>加载角色…</p>:error?<p className="aw-error" role="alert">{error}</p>:!roles.length?<p className="aw-role-selector-message">暂无已授权角色，请先在资产库保存角色档案。</p>:<div className="aw-role-selector-list">{roles.map(role=>{
      const references=roleReferences(role,assets,includeAudio),images=references.filter(asset=>asset.mime.startsWith('image/')),audio=references.find(asset=>asset.mime.startsWith('audio/')),selected=selectedRoleIds.includes(role.id);
      return <button type="button" key={role.id} className={selected?'selected':''} aria-pressed={selected} disabled={disabled||!images.length} onClick={()=>onSelect(role,references)} title={!images.length?'角色图片已缺失或归档':role.title}>
        <span className="aw-role-selector-cover">{images[0]?<img src={images[0].url} alt=""/>:<UserRound size={21}/>}</span><span><strong>{role.title}</strong><small>{images.length} 张参考图{audio?' · 声音参考':''}{role.data.voice?.id?' · 已有音色':''}</small></span>{selected?<Check size={16}/>:audio?<AudioLines size={14}/>:null}
      </button>;
    })}</div>}
  </section>;
}
