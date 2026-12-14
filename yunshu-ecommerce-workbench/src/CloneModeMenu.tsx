import { useEffect, useRef } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { CLONE_MODES, cloneMode } from './clone-modes.mjs';

export default function CloneModeMenu({ value, open, disabled=false, onToggle, onClose, onSelect }: { value:string; open:boolean; disabled?:boolean; onToggle:()=>void; onClose:()=>void; onSelect:(value:string)=>void }) {
  const host=useRef<HTMLDivElement>(null),trigger=useRef<HTMLButtonElement>(null),callbacks=useRef({onClose,onSelect});
  callbacks.current={onClose,onSelect};
  const current=cloneMode(value);
  const dismiss=()=>{callbacks.current.onClose();trigger.current?.focus();};
  useEffect(()=>{
    if(!open)return;
    const outside=(event:MouseEvent)=>{if(!host.current?.contains(event.target as Node))dismiss();};
    const keyboard=(event:KeyboardEvent)=>{if(event.key==='Escape'){event.preventDefault();dismiss();}};
    document.addEventListener('click',outside);document.addEventListener('keydown',keyboard);
    return()=>{document.removeEventListener('click',outside);document.removeEventListener('keydown',keyboard);};
  },[open]);
  return <div className="creation-clone-mode" ref={host}>
    <button ref={trigger} className="creation-clone-mode-trigger" type="button" disabled={disabled} aria-label={'复刻方式：'+current.name} aria-haspopup="dialog" aria-expanded={open} onClick={onToggle}>
      <img src={current.icon} alt=""/><span><strong>{current.name}</strong><small>{current.description}</small></span><ChevronDown size={14}/>
    </button>
    {open&&<div className="creation-clone-mode-menu" role="dialog" aria-label="选择复刻方式">
      <div className="creation-clone-mode-title"><strong>选择复刻方式</strong><span>延续精彩，演绎不同</span></div>
      <div className="creation-clone-mode-grid">{CLONE_MODES.map(mode=><button key={mode.value} type="button" className={'creation-clone-mode-card '+(current.value===mode.value?'selected':'')} aria-pressed={current.value===mode.value} disabled={!mode.available} title={mode.available?mode.description:mode.description+'；'+mode.unavailableReason} onClick={()=>{if(mode.available){callbacks.current.onSelect(mode.value);dismiss();}}}>
        <img src={mode.icon} alt=""/><span><strong>{mode.name}</strong><small>{mode.available?mode.description:mode.unavailableReason}</small></span>{current.value===mode.value&&<i aria-hidden="true"><Check size={10}/></i>}
      </button>)}</div>
    </div>}
  </div>;
}
