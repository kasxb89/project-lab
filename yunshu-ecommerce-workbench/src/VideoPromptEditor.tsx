import { useLayoutEffect, useRef } from 'react';
import type { DirectorDocument } from './applied-director-document.mjs';

function replaceSelection(text:string) {
 const selection=window.getSelection();if(!selection?.rangeCount)return;const range=selection.getRangeAt(0);range.deleteContents();const node=document.createTextNode(text);range.insertNode(node);range.setStartAfter(node);range.collapse(true);selection.removeAllRanges();selection.addRange(range);
}

export default function VideoPromptEditor({value,document:structured,contextKey,maxLength,placeholder,onChange}:{value:string;document?:DirectorDocument;contextKey:string;maxLength:number;placeholder:string;onChange:(text:string)=>void}) {
 const root=useRef<HTMLDivElement>(null),domValue=useRef<string|null>(null),domContext=useRef(''),composing=useRef(false),pending=useRef(false),callback=useRef(onChange);callback.current=onChange;
 const sync=()=>{const node=root.current;if(!node)return;if(domContext.current===contextKey&&domValue.current===value){pending.current=false;return;}if(composing.current){pending.current=true;return;}node.replaceChildren();
  if(structured){for(const block of structured.blocks){const line=document.createElement('div');line.className='video-prompt-'+block.type;const labels=structured.references.map(ref=>ref.label).sort((a,b)=>b.length-a.length),pattern=labels.length?new RegExp('('+labels.map(label=>label.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|')+')(?![0-9])','g'):null;
   for(const part of pattern?block.text.split(pattern):[block.text]){const reference=structured.references.find(ref=>ref.label===part);if(reference){const chip=document.createElement('span');chip.className='video-prompt-reference';chip.contentEditable='false';chip.title=reference.name;chip.textContent=part;line.append(chip);}else line.append(document.createTextNode(part));}node.append(line);}
  }else node.textContent=value;
  domValue.current=value;domContext.current=contextKey;pending.current=false;
 };
 useLayoutEffect(sync,[value,contextKey,structured]);
 const emit=()=>{const node=root.current;if(!node||composing.current)return;const raw=node.innerText.replace(/\r\n?/g,'\n').replace(/\u00a0/g,' '),text=raw.slice(0,maxLength);
  // IME commits and paragraph insertion can bypass beforeinput. Normalize the
  // final value here; ordinary edits keep their existing DOM and caret.
  if(raw.length>maxLength){node.textContent=text;const selection=window.getSelection();if(selection){const range=document.createRange();range.selectNodeContents(node);range.collapse(false);selection.removeAllRanges();selection.addRange(range);}}
  const previous=domValue.current;domValue.current=text;if(text!==previous)callback.current(text);
 };
 return <div ref={root} className="video-prompt-editor" role="textbox" aria-label="补充说明与提示词" aria-multiline="true" aria-description="可直接编辑完整脚本，修改后按当前正文作为手工提示词生成。" contentEditable suppressContentEditableWarning data-placeholder={placeholder} spellCheck={false} onInput={()=>{if(!composing.current)emit();}} onCompositionStart={()=>{composing.current=true;}} onCompositionEnd={()=>{composing.current=false;if(pending.current)sync();else emit();}} onBeforeInput={event=>{if(composing.current)return;const input=event.nativeEvent as InputEvent,node=root.current;if(input.inputType?.startsWith('insert')&&input.data&&node){const selected=window.getSelection()?.toString().length||0;if(node.innerText.length-selected+input.data.length>maxLength)event.preventDefault();}}} onPaste={event=>{event.preventDefault();const text=event.clipboardData.getData('text/plain'),existing=root.current?.innerText||'',selected=window.getSelection()?.toString().length||0;replaceSelection(text.slice(0,Math.max(0,maxLength-existing.length+selected)));emit();}}/ >;
}
