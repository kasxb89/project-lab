import { Fragment, type ReactNode } from 'react';
import './agent-message.css';

/** Deliberately small Markdown subset for chat; never parses or injects HTML. */
export function agentMessageHref(raw:string):string|null {
  if(!/^(https?:\/\/|mailto:)/i.test(raw)||/[\s\u0000-\u001f\u007f<>\\]/.test(raw)||/%(?:0[0-9a-f]|1[0-9a-f]|7f)/i.test(raw))return null;
  try{
    const url=new URL(raw);
    if(['http:','https:'].includes(url.protocol)&&url.hostname&&!url.username&&!url.password)return url.href;
    if(url.protocol==='mailto:'&&url.pathname&&!url.username&&!url.password)return url.href;
  }catch{/* Invalid/unknown destinations remain literal Markdown. */}
  return null;
}

function markdownLink(text:string,start:number) {
  if(text[start]!=='[')return null;
  let cursor=start+1,brackets=1;
  for(;cursor<Math.min(text.length,start+4096);cursor++){
    if(text[cursor]==='\\'){cursor++;continue;}
    if(text[cursor]==='['&&++brackets>8)return null;
    if(text[cursor]===']'&&!--brackets)break;
  }
  if(brackets||text[cursor+1]!=='(')return null;
  const label=text.slice(start+1,cursor),targetStart=cursor+2;let parentheses=1;
  cursor=targetStart;
  for(;cursor<text.length;cursor++){
    if(text[cursor]==='\\'){cursor++;continue;}
    if(text[cursor]==='(')parentheses++;
    if(text[cursor]===')'&&!--parentheses)break;
  }
  return parentheses?null:{label,target:text.slice(targetStart,cursor),end:cursor+1};
}
function closingEmphasis(text:string,marker:string,start:number) {
  let end=text.indexOf(marker,start);
  while(end!==-1){
    if(end>start&&!/\s/.test(text[end-1])&&text[end-1]!=='\\'&&(marker!=='_'||!/[\p{L}\p{N}]/u.test(text[end+1]||'')))return end;
    end=text.indexOf(marker,end+marker.length);
  }
  return -1;
}
function inline(text:string,depth=0,links=true):ReactNode[] {
  if(depth>8)return[text];
  const result:ReactNode[]=[];
  const literal=(value:string)=>{if(!value)return;const last=result.at(-1);if(typeof last==='string')result[result.length-1]=last+value;else result.push(value);};
  for(let cursor=0;cursor<text.length;){
    const start=cursor,char=text[cursor];
    if(char==='\\'&&/[\\`*_[\]{}()#+\-.!>]/.test(text[cursor+1]||'')){literal(text[cursor+1]);cursor+=2;continue;}
    if(char==='\n'){result.push(<br key={'br:'+cursor}/>);cursor++;continue;}
    if(char==='`'){
      let count=1;while(text[cursor+count]==='`')count++;
      const marker='`'.repeat(count);let end=text.indexOf(marker,cursor+count);
      while(end!==-1&&(text[end-1]==='`'||text[end+count]==='`'))end=text.indexOf(marker,end+count);
      if(end!==-1){result.push(<code key={'code:'+cursor}>{text.slice(cursor+count,end).replace(/\n/g,' ')}</code>);cursor=end+count;continue;}
      literal(marker);cursor+=count;continue;
    }
    if(char==='!'&&text[cursor+1]==='['){const image=markdownLink(text,cursor+1);if(image){literal(text.slice(cursor,image.end));cursor=image.end;continue;}}
    if(char==='['){
      const link=markdownLink(text,cursor);
      if(link){const href=links&&link.label.trim()?agentMessageHref(link.target):null;if(href)result.push(<a key={'link:'+cursor} href={href} target={href.startsWith('mailto:')?undefined:'_blank'} rel="noopener noreferrer" referrerPolicy="no-referrer">{inline(link.label,depth+1,false)}</a>);else literal(text.slice(cursor,link.end));cursor=link.end;continue;}
    }
    if(char==='<'){
      const end=text.indexOf('>',cursor+1),target=end!==-1?text.slice(cursor+1,end):'',href=links?agentMessageHref(target):null;
      if(href){result.push(<a key={'auto:'+cursor} href={href} target={href.startsWith('mailto:')?undefined:'_blank'} rel="noopener noreferrer" referrerPolicy="no-referrer">{target}</a>);cursor=end+1;continue;}
    }
    const marker=text.startsWith('**',cursor)?'**':text.startsWith('__',cursor)?'__':char==='*'?'*':char==='_'?'_':'';
    if(marker&&!/\s/.test(text[cursor+marker.length]||' ')&&(marker[0]!=='_'||!/[\p{L}\p{N}]/u.test(text[cursor-1]||''))){
      const end=closingEmphasis(text,marker,cursor+marker.length);
      if(end!==-1){const children=inline(text.slice(cursor+marker.length,end),depth+1,links);result.push(marker.length===2?<strong key={'strong:'+cursor}>{children}</strong>:<em key={'em:'+cursor}>{children}</em>);cursor=end+marker.length;continue;}
    }
    literal(text.slice(start,start+1));cursor++;
  }
  return result;
}

const heading=(line:string)=>/^(#{1,4})[ \t]+(.+?)(?:[ \t]+#+[ \t]*)?$/.exec(line);
const fence=(line:string)=>/^ {0,3}(`{3,}|~{3,})([^`~]*)$/.exec(line);
function listItem(line:string) {
  const match=/^( {0,3})(?:([-+*])|(\d{1,9})[.)])[ \t]+(.*)$/.exec(line);
  return match?{indent:match[1].length,ordered:!!match[3],start:Number(match[3]||1),content:match[4],width:line.length-match[4].length}:null;
}
const blockStart=(line:string)=>!!heading(line)||!!fence(line)||/^ {0,3}>/.test(line)||!!listItem(line);
function blocks(lines:string[],depth=0):ReactNode[] {
  if(depth>8)return[<p className="agent-message-literal" key="depth">{lines.join('\n')}</p>];
  const result:ReactNode[]=[];
  for(let cursor=0;cursor<lines.length;){
    if(!lines[cursor].trim()){cursor++;continue;}
    const start=cursor,line=lines[cursor],code=fence(line),title=heading(line),item=listItem(line);
    if(code){
      const marker=code[1][0],length=code[1].length;let end=cursor+1;
      for(;end<lines.length;end++){const closing=new RegExp('^ {0,3}'+(marker==='`'?'`':'~')+'{'+length+',}[ \\t]*$');if(closing.test(lines[end]))break;}
      if(end<lines.length){const language=code[2].trim();result.push(<pre key={'pre:'+start}><code data-language={/^[\w+-]{1,30}$/.test(language)?language:undefined}>{lines.slice(cursor+1,end).join('\n')}</code></pre>);cursor=end+1;continue;}
      // Incomplete/unknown fences stay visible instead of swallowing the reply.
      result.push(<p className="agent-message-literal" key={'raw-fence:'+start}>{lines.slice(cursor).join('\n')}</p>);break;
    }
    if(title){const content=inline(title[2]);result.push(title[1].length===1?<h1 key={start}>{content}</h1>:title[1].length===2?<h2 key={start}>{content}</h2>:title[1].length===3?<h3 key={start}>{content}</h3>:<h4 key={start}>{content}</h4>);cursor++;continue;}
    if(/^ {0,3}>/.test(line)){
      const quote:string[]=[];while(cursor<lines.length&&/^ {0,3}>/.test(lines[cursor]))quote.push(lines[cursor++].replace(/^ {0,3}> ?/,''));
      result.push(<blockquote key={'quote:'+start}>{blocks(quote,depth+1)}</blockquote>);continue;
    }
    if(item){
      const items:ReactNode[]=[];
      while(cursor<lines.length){
        const next=listItem(lines[cursor]);if(!next||next.indent!==item.indent||next.ordered!==item.ordered)break;
        const itemStart=cursor++,content=[next.content];
        while(cursor<lines.length){
          const continuation=lines[cursor],nested=listItem(continuation),indent=/^ */.exec(continuation)![0].length;
          if(!continuation.trim())break;
          if(indent<=item.indent||nested&&nested.indent===item.indent)break;
          content.push(continuation.slice(Math.min(indent,next.width)));cursor++;
        }
        items.push(<li key={itemStart}>{blocks(content,depth+1)}</li>);
        if(cursor<lines.length&&!lines[cursor].trim()){const following=listItem(lines[cursor+1]||'');if(following?.indent===item.indent&&following.ordered===item.ordered)cursor++;else break;}
      }
      result.push(item.ordered?<ol key={'list:'+start} start={item.start}>{items}</ol>:<ul key={'list:'+start}>{items}</ul>);continue;
    }
    const paragraph=[line];cursor++;
    while(cursor<lines.length&&lines[cursor].trim()&&!blockStart(lines[cursor]))paragraph.push(lines[cursor++]);
    result.push(<p key={'p:'+start}>{inline(paragraph.join('\n'))}</p>);
  }
  return result;
}

export default function AgentMessage({text,className=''}:{text:string;className?:string}) {
  return <div className={'agent-message'+(className?' '+className:'')}>{blocks(text.replace(/\r\n?/g,'\n').split('\n')).map((node,index)=><Fragment key={index}>{node}</Fragment>)}</div>;
}
