import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { AudioLines, LoaderCircle } from 'lucide-react';
import SourceIcon from './SourceIcon';
import type { Asset } from '../shared/types';
import { workspaceApi, type WorkspaceRecord } from './workspace-api';
import { assetEditDraft, assetEditPatch } from './asset-edit-draft.mjs';

interface AssetEditDialogProps {
  asset:Asset;
  libraries:WorkspaceRecord[];
  onClose:()=>void;
  onSaved:(asset:Asset)=>void;
}
export default function AssetEditDialog({asset,libraries,onClose,onSaved}:AssetEditDialogProps) {
  const [draft,setDraft]=useState(()=>assetEditDraft(asset)),[saving,setSaving]=useState(false),[error,setError]=useState('');
  const dialog=useRef<HTMLFormElement>(null),nameInput=useRef<HTMLInputElement>(null),pending=useRef(false),mounted=useRef(true),currentAsset=useRef(asset.id),closeAction=useRef(onClose);
  currentAsset.current=asset.id;closeAction.current=onClose;
  useEffect(()=>{
    mounted.current=true;const previous=document.activeElement,overflow=document.body.style.overflow;
    document.body.style.overflow='hidden';nameInput.current?.focus();
    const key=(event:KeyboardEvent)=>{
      if(event.key==='Escape'){event.preventDefault();if(!pending.current)closeAction.current();}
      if(event.key==='Tab'&&dialog.current){
        const items=[...dialog.current.querySelectorAll<HTMLElement>('button:not([disabled]),input:not([disabled]):not([readonly]),select:not([disabled]),audio[controls]')],first=items[0],last=items.at(-1);
        if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}
        else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}
      }
    };
    document.addEventListener('keydown',key);
    return()=>{mounted.current=false;document.body.style.overflow=overflow;document.removeEventListener('keydown',key);if(previous instanceof HTMLElement&&previous.isConnected)previous.focus();};
  },[]);
  const save=async()=>{
    if(pending.current)return;
    let patch;
    try{patch=assetEditPatch(draft,libraries);}catch(reason){setError((reason as Error).message);return;}
    const selected=asset.id;pending.current=true;setSaving(true);setError('');
    try{
      const updated=await workspaceApi.asset(selected,patch);
      if(mounted.current&&currentAsset.current===selected)onSaved(updated);
    }catch(reason){if(mounted.current&&currentAsset.current===selected)setError((reason as Error).message);}
    finally{pending.current=false;if(mounted.current&&currentAsset.current===selected)setSaving(false);}
  };
  const close=()=>{if(!pending.current)onClose();};
  return <div className="aw-backdrop aw-asset-edit-backdrop" onMouseDown={event=>{if(event.target===event.currentTarget)close();}}><form ref={dialog} className="aw-modal aw-asset-edit-modal" role="dialog" aria-modal="true" aria-label="编辑资产" onSubmit={event=>{event.preventDefault();void save();}}>
    <header><h2>编辑资产</h2><button type="button" aria-label="关闭编辑资产" disabled={saving} onClick={close}><SourceIcon name="asset-edit-0" size={16}/></button></header>
    <div className="aw-asset-edit-preview">{asset.mime.startsWith('video/')?<video src={asset.url} muted playsInline preload="metadata"/>:asset.mime.startsWith('audio/')?<><AudioLines size={35}/><audio src={asset.url} controls preload="metadata"/></>:<img src={asset.url} alt={asset.name}/>}</div>
    <label>名称<div className="aw-asset-edit-name"><input ref={nameInput} aria-label="资产名称" value={draft.name} disabled={saving} maxLength={250-draft.extension.length} onChange={event=>{setDraft(value=>({...value,name:event.target.value}));setError('');}}/>{draft.extension&&<span aria-label="文件扩展名">{draft.extension}</span>}</div></label>
    <label className="aw-asset-edit-library"><span><SourceIcon name="asset-edit-1" size={14}/>资产库</span><AssetLibraryPicker libraries={libraries} value={draft.libraryId} disabled={saving} onChange={libraryId=>{setDraft(value=>({...value,libraryId}));setError('');}}/></label>
    {error&&<p className="aw-error" role="alert">{error}</p>}
    <footer><button className="aw-button" type="button" disabled={saving} onClick={close}>取消</button><button className="aw-button dark" type="submit" disabled={saving||!draft.name.trim()}>{saving?<LoaderCircle size={14} className="spin"/>:'保存'}</button></footer>
  </form></div>;
}


function AssetLibraryPicker({libraries,value,disabled,onChange}:{libraries:WorkspaceRecord[];value:string;disabled:boolean;onChange:(value:string)=>void}) {
  const entries=[{id:'',title:'默认'},...libraries.filter(item=>!item.archived).map(item=>({id:item.id,title:item.title}))];
  const [open,setOpen]=useState(false),[active,setActive]=useState(0),[placement,setPlacement]=useState({left:0,top:0,width:0,maxHeight:240});
  const id=useId(),host=useRef<HTMLDivElement>(null),trigger=useRef<HTMLButtonElement>(null),options=useRef<(HTMLButtonElement|null)[]>([]),opened=useRef(false),alive=useRef(true),blocked=useRef(disabled);
  blocked.current=disabled;
  const selected=entries.findIndex(entry=>entry.id===value),highlight=Math.min(active,entries.length-1),label=entries[selected]?.title||'请选择资产库';
  const close=(restore=true)=>{opened.current=false;if(!alive.current)return;setOpen(false);if(restore)trigger.current?.focus();};
  const position=()=>{
    const rect=trigger.current?.getBoundingClientRect();if(!rect)return;
    const width=Math.min(rect.width,Math.max(0,window.innerWidth-24)),maxHeight=Math.min(240,Math.max(0,window.innerHeight-24)),height=Math.min(10+entries.length*31,maxHeight),below=rect.bottom+4;
    const left=Math.max(12,Math.min(rect.left,window.innerWidth-width-12)),top=Math.max(12,Math.min(below+height<=window.innerHeight-12?below:rect.top-height-4,window.innerHeight-height-12));
    setPlacement({left,top,width,maxHeight});
  };
  const show=(index=Math.max(0,selected))=>{if(blocked.current||!alive.current)return;opened.current=true;setActive(index);position();setOpen(true);};
  const choose=(index:number)=>{if(!opened.current||blocked.current||!alive.current||!entries[index])return;onChange(entries[index].id);close();};
  const tabAway=(backward:boolean)=>{
    const control=trigger.current;if(!control)return;
    const form=control.closest('form'),scope=form||document;
    const candidates=[...scope.querySelectorAll<HTMLElement>('button:not([disabled]),input:not([disabled]):not([readonly]),select:not([disabled]),textarea:not([disabled]),audio[controls],[tabindex]:not([tabindex="-1"])')].filter(node=>node.tabIndex>=0&&node.getClientRects().length>0&&(!host.current?.contains(node)||node===control));
    const index=candidates.indexOf(control),next=candidates[(index+(backward?-1:1)+candidates.length)%candidates.length];close(false);
    if(next)queueMicrotask(()=>{if(alive.current&&host.current?.isConnected&&next.isConnected)next.focus();});
  };
  const keys=(event:ReactKeyboardEvent<HTMLElement>)=>{
    if(event.key==='Escape'){if(open){event.preventDefault();event.stopPropagation();close();}}
    else if(event.key==='Tab'){if(open){event.preventDefault();event.stopPropagation();tabAway(event.shiftKey);}}
    else if(event.key==='ArrowDown'||event.key==='ArrowUp'){
      event.preventDefault();if(open){const direction=event.key==='ArrowDown'?1:-1;setActive(index=>(Math.min(index,entries.length-1)+direction+entries.length)%entries.length);}else show();
    }else if(event.key==='Home'||event.key==='End'){
      event.preventDefault();const index=event.key==='Home'?0:entries.length-1;if(open)setActive(index);else show(index);
    }else if(open&&(event.key==='Enter'||event.key===' ')){event.preventDefault();event.stopPropagation();choose(highlight);}
  };
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;opened.current=false;};},[]);
  useEffect(()=>{if(disabled)close(false);},[disabled]);
  useLayoutEffect(()=>{if(open){position();options.current[highlight]?.focus();}},[open,highlight,entries.length]);
  useEffect(()=>{
    if(!open)return;
    const outside=(event:PointerEvent)=>{if(!host.current?.contains(event.target as Node))close(false);};
    // Capture Escape before the parent dialog's document listener: one press
    // closes this list and the next press can close the asset edit dialog.
    const escape=(event:KeyboardEvent)=>{if(event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();close();}};
    document.addEventListener('pointerdown',outside);document.addEventListener('keydown',escape,true);window.addEventListener('resize',position);window.addEventListener('scroll',position,true);
    return()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape,true);window.removeEventListener('resize',position);window.removeEventListener('scroll',position,true);};
  },[open,entries.length]);
  return <div ref={host} className="aw-asset-library-picker"><button ref={trigger} type="button" role="combobox" aria-label="资产所属库" aria-haspopup="listbox" aria-expanded={open} aria-controls={id} disabled={disabled} className="aw-asset-library-trigger" onClick={()=>open?close():show()} onKeyDown={keys}><SourceIcon name={value?'asset-edit-1':'asset-edit-2'} size={14}/><span>{label}</span><SourceIcon name="asset-edit-3" size={14} className={open?'expanded':''}/></button>{open&&!disabled&&<div role="listbox" id={id} aria-label="选择资产库" className="aw-asset-library-menu" style={placement} onKeyDown={keys}>{entries.map((entry,index)=><button ref={node=>{options.current[index]=node;}} key={entry.id} type="button" role="option" tabIndex={index===highlight?0:-1} aria-selected={entry.id===value} onFocus={()=>setActive(index)} onClick={()=>choose(index)}><SourceIcon name={entry.id?'asset-edit-1':'asset-edit-2'} size={14}/><span>{entry.title}</span>{entry.id===value&&<SourceIcon name="asset-edit-check" size={14}/>}</button>)}</div>}</div>;
}
