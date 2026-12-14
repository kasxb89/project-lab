import { useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { AnimatePresence, motion, MotionConfig } from 'motion/react';
import { Search, X, Menu, ChevronRight, ChevronDown, ArrowUpRight, ArrowLeft, ArrowRight, Download, Copy, Check, BookOpen, Terminal, MessageSquare, Network, Monitor, Command, Pause, Play, ExternalLink, Sparkles, Aperture, Files, Code2, Workflow, ChartNoAxesCombined, Radio, BriefcaseBusiness, Puzzle, FolderOpen, List, CheckCircle2, FileText, CircleHelp } from 'lucide-react';
import data from './data/guides.json';
import GlobalBackdrop from './GlobalBackdrop.jsx';
import useReducedMotion from './useReducedMotion.js';
import '@fontsource-variable/manrope';
import './guide.css';
import './warm-theme.css';

const { articles, categories } = data;
const categoryIcons = { Download, Sparkles, Aperture, Files, Code2, Workflow, ChartNoAxesCombined, Radio, BriefcaseBusiness, Puzzle, FolderOpen };

const articleById = Object.assign(Object.create(null), Object.fromEntries(articles.map(a=>[a.id,a])));
const platformName = {windows:'Windows',macos:'macOS'};
function readRoute(){const parts=location.hash.replace(/^#/,'').split('/');return articleById[parts[1]]?{id:parts[1],section:parts[2]}:articleById[location.hash.replace('#lesson-','')]?{id:location.hash.replace('#lesson-','')}: {id:articles[0].id};}
function loadValue(key,fallback){try{return JSON.parse(localStorage.getItem(key))??fallback;}catch{return fallback;}}
function useStored(key,fallback){const[value,setValue]=useState(()=>loadValue(key,fallback));useEffect(()=>{try{localStorage.setItem(key,JSON.stringify(value));}catch{}},[key,value]);return[value,setValue];}
async function copyText(text){
  if(navigator.clipboard?.writeText){try{await navigator.clipboard.writeText(text);return;}catch{}}
  const previous=document.activeElement;const field=document.createElement('textarea');field.value=text;field.style.cssText='position:fixed;left:0;top:0;opacity:0;pointer-events:none';document.body.append(field);field.focus();field.select();const ok=document.execCommand('copy');field.remove();previous?.focus();if(!ok)throw Error('copy');
}
function CopyButton({text,label='复制',className=''}){
  const[state,setState]=useState('idle');const timer=useRef();
  useEffect(()=>()=>clearTimeout(timer.current),[]);
  return <button className={`copy-action ${className}`} onClick={async()=>{try{await copyText(text);setState('done');}catch{setState('error');}clearTimeout(timer.current);timer.current=setTimeout(()=>setState('idle'),2200);}} aria-label={state==='done'?'已复制':label}>{state==='done'?<Check size={15}/>:<Copy size={15}/>}<span aria-live="polite">{state==='done'?'已复制':state==='error'?'请选中文字复制':label}</span></button>;
}
function CodeBlock({children}){
  const code=Array.isArray(children)?children[0]:children;
  const text=String(code?.props?.children||'').replace(/\n$/,'');
  const lang=(code?.props?.className||'').replace('language-','')||'text';
  return <div className="command-block"><div className="command-top"><span><Terminal size={14}/>{lang==='powershell'?'PowerShell':lang==='shell'?'终端':lang==='markdown'?'Markdown':'可复制内容'}</span><CopyButton text={text} label="复制代码"/></div><pre><code>{text}</code></pre></div>;
}
const markdownComponents={pre:CodeBlock,a:({href,children})=>{const external=/^https?:/.test(href||'');const newWindow=external||href?.startsWith('/examples/');return <a href={href} {...(newWindow?{target:'_blank',rel:'noopener noreferrer'}:{})} {...(href?.startsWith('/downloads/')?{download:true}:{})}>{children}{external&&<ArrowUpRight size={13} className="inline-link-icon" aria-hidden="true"/>}</a>;},table:({children})=><div className="table-scroll" tabIndex={0}><table>{children}</table></div>};
function Markdown({children}){return <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>{children}</ReactMarkdown>;}
function Dialog({label,onClose,children,className=''}){
  const ref=useRef(null);const closeRef=useRef(onClose);closeRef.current=onClose;
  useEffect(()=>{const node=ref.current;const previous=document.activeElement;node.showModal();return()=>{node.close();if(previous?.isConnected)previous.focus();};},[]);
  return <dialog ref={ref} className={`guide-dialog ${className}`} aria-label={label} onCancel={e=>{e.preventDefault();closeRef.current();}} onClick={e=>{if(e.target===ref.current)closeRef.current();}}>{children}</dialog>;
}
function PlatformTabs({value,onChange}){
  return <div className="system-picker"><span><Monitor size={15}/>选择你的系统</span><div role="tablist" aria-label="操作系统">{Object.entries(platformName).map(([id,name])=><button key={id} role="tab" aria-selected={value===id} tabIndex={value===id?0:-1} onClick={()=>onChange(id)} onKeyDown={e=>{if(['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();onChange(id==='windows'?'macos':'windows');e.currentTarget.parentNode.querySelector(`[aria-selected="false"]`)?.focus();}}}>{id==='windows'?<Monitor size={15}/>:<Command size={15}/>} {name}</button>)}</div></div>;
}
function Sidebar({activeId,done,onNavigate,compact=false}){
  const[query,setQuery]=useState('');
  const[expanded,setExpanded]=useState(()=>[articleById[activeId].category]);
  const activeCategory=articleById[activeId].category;
  useEffect(()=>setExpanded(prev=>prev.includes(activeCategory)?prev:[...prev,activeCategory]),[activeCategory]);
  const matches=articles.filter(a=>!query||`${a.title} ${a.description}`.toLowerCase().includes(query.trim().toLowerCase()));
  return <div className={`guide-sidebar-content ${compact?'compact':''}`}><div className="sidebar-title"><span>教程目录</span><span className="mono">{articles.length} 篇</span></div><label className="sidebar-search"><Search size={15}/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="筛选目录…" aria-label="筛选教程目录"/>{query&&<button onClick={()=>setQuery('')} aria-label="清除目录筛选"><X size={13}/></button>}</label><nav aria-label={compact?'移动端教程目录':'教程分类'}>{categories.map(c=>{
    const rows=matches.filter(a=>a.category===c.id);if(!rows.length)return null;
    const Icon=categoryIcons[c.icon] || FolderOpen;const open=query||expanded.includes(c.id);
    return <div className="nav-group" key={c.id}><button className={`nav-category ${activeCategory===c.id?'selected':''}`} aria-expanded={!!open} onClick={()=>setExpanded(prev=>prev.includes(c.id)?prev.filter(id=>id!==c.id):[...prev,c.id])}><Icon size={16}/><span>{c.name}</span><small>{c.count}</small><ChevronDown size={13} className={open?'expanded':''}/></button><AnimatePresence initial={false}>{open&&<motion.div className="nav-articles" initial={{opacity:0,height:0}} animate={{opacity:1,height:'auto'}} exit={{opacity:0,height:0}} transition={{duration:.18}}>{rows.map(a=><a key={a.id} href={`#guide/${a.id}`} className={a.id===activeId?'active':''} aria-current={a.id===activeId?'page':undefined} onClick={()=>onNavigate?.()}><span>{a.title}</span>{done.includes(a.id)?<Check size={12}/>:a.id===activeId?<span className="current-dot"/>:null}</a>)}</motion.div>}</AnimatePresence></div>;
  })}{!matches.length&&<div className="sidebar-empty">没有匹配的目录<button onClick={()=>setQuery('')}>清除筛选</button></div>}</nav><div className="sidebar-bottom"><a href="#guide/brief" onClick={()=>onNavigate?.()}><List size={15}/>第一课<ArrowUpRight size={13}/></a><div><CheckCircle2 size={14}/><span>本机已完成 {done.length} 篇</span></div></div></div>;
}
function SearchDialog({onClose}){
  const[query,setQuery]=useState('');const[selected,setSelected]=useState(0);const input=useRef(null);
  const results=useMemo(()=>{const words=query.toLowerCase().trim().split(/\s+/).filter(Boolean);return (words.length?articles.filter(a=>words.every(w=>a.searchText.toLowerCase().includes(w))):articles).slice(0,18);},[query]);
  function choose(article){if(!article)return;location.hash=`guide/${article.id}`;onClose();}
  useEffect(()=>setSelected(0),[query]);
  useEffect(()=>{document.getElementById(`search-result-${selected}`)?.scrollIntoView({block:'nearest'});},[selected]);
  return <Dialog label="搜索教程" onClose={onClose} className="guide-search-dialog"><div className="guide-search-input"><Search size={21}/><input ref={input} autoFocus value={query} onChange={e=>setQuery(e.target.value)} placeholder="搜索教程关键字…" aria-label="全站搜索" aria-controls="guide-search-results" aria-activedescendant={results[selected]?`search-result-${selected}`:undefined} onKeyDown={e=>{if(e.key==='ArrowDown'){e.preventDefault();setSelected(i=>Math.min(i+1,results.length-1));}if(e.key==='ArrowUp'){e.preventDefault();setSelected(i=>Math.max(0,i-1));}if(e.key==='Enter'){e.preventDefault();choose(results[selected]);}}}/><button className="square-action" onClick={onClose} aria-label="关闭搜索"><X size={19}/></button></div><div className="guide-search-results" id="guide-search-results"><p className="results-label">{query?`找到 ${results.length}${results.length===18?'+':''} 篇相关教程`:'常用教程'}</p>{results.map((a,i)=><button id={`search-result-${i}`} key={a.id} className={i===selected?'search-row active':'search-row'} onMouseEnter={()=>setSelected(i)} onClick={()=>choose(a)}><span className="search-result-icon"><FileText size={18}/></span><span><strong>{a.title}</strong><small>{a.category} · {a.type}</small></span><ArrowUpRight size={17}/></button>)}{!results.length&&<div className="search-no-results"><CircleHelp size={30}/><strong>还没有找到匹配内容</strong><p>试试“受众”“日期”或“改写”。</p><button className="guide-btn" onClick={()=>{setQuery('');input.current?.focus();}}>清除搜索</button></div>}</div><div className="guide-search-help"><span><kbd>↑</kbd><kbd>↓</kbd>选择 <kbd>Enter</kbd>打开</span><span><kbd>Esc</kbd>关闭</span></div></Dialog>;
}

export default function GuideApp(){
  const[route,setRoute]=useState(readRoute);const[savedPlatform,setPlatform]=useStored('ai-guide:platform',/Mac/.test(navigator.platform)?'macos':'windows');const platform=savedPlatform==='macos'?'macos':'windows';
  const[savedDone,setDone]=useStored('ai-guide:completed',[]);const done=Array.isArray(savedDone)?savedDone.filter(id=>articleById[id]):[];
  const[searchOpen,setSearchOpen]=useState(false);const[menuOpen,setMenuOpen]=useState(false);const[paused,setPaused]=useState(false);const[currentSection,setCurrentSection]=useState('section-1');
  const reduced=useReducedMotion();const titleRef=useRef(null);
  const article=articleById[route.id]||articles[0];
  const sections=article.sections.filter(s=>!s.platform||s.platform===platform);
  const siblings=articles.filter(a=>a.category===article.category);const articleIndex=siblings.findIndex(a=>a.id===article.id);const previous=siblings[articleIndex-1];const next=siblings[articleIndex+1];
  const articleText=`# ${article.title}\n\n${sections.map(s=>`## ${s.title}\n\n${s.body}`).join('\n\n')}`;
  useEffect(()=>{const change=()=>{setRoute(readRoute());setMenuOpen(false);};const key=e=>{if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'){e.preventDefault();setMenuOpen(false);setSearchOpen(v=>!v);}};addEventListener('hashchange',change);addEventListener('popstate',change);addEventListener('keydown',key);return()=>{removeEventListener('hashchange',change);removeEventListener('popstate',change);removeEventListener('keydown',key);};},[]);
  useEffect(()=>{document.title=`${article.title} · AI 工具手册`;const frame=requestAnimationFrame(()=>{const section=route.section&&document.getElementById(route.section);if(section)section.scrollIntoView({block:'start'});else{window.scrollTo({top:0,behavior:'instant'});titleRef.current?.focus({preventScroll:true});}setCurrentSection(sections[0]?.id);});return()=>cancelAnimationFrame(frame);},[article.id,route.section]);
  useEffect(()=>{const observer=new IntersectionObserver(entries=>{const visible=entries.filter(e=>e.isIntersecting);if(visible.length)setCurrentSection(visible[0].target.id);},{rootMargin:'-90px 0px -65% 0px',threshold:0});document.querySelectorAll('.guide-section').forEach(node=>observer.observe(node));return()=>observer.disconnect();},[article.id,platform]);
  function jump(id){document.getElementById(id)?.scrollIntoView({block:'start',behavior:'auto'});setCurrentSection(id);history.replaceState({},'',`#guide/${article.id}/${id}`);}
  return <MotionConfig reducedMotion={reduced?'always':'never'}><div className="guide-app"><GlobalBackdrop paused={paused||searchOpen||menuOpen}/><a className="guide-skip" href="#guide-content" onClick={e=>{e.preventDefault();document.getElementById("guide-content")?.focus();}}>跳到教程正文</a><header className="guide-header"><div className="guide-header-inner"><a className="guide-brand" href="#guide/brief"><span className="guide-brand-mark"><span/><span/><span/><span/></span><span>AI 工具手册<small>需求 · 核对 · 修订</small></span></a><nav className="header-links" aria-label="主导航"><a href="#guide/brief" className={article.category==='practice'?'active':''}>写需求</a><a href="#guide/review">看结果</a><a href="#guide/revise">做修订</a></nav><div className="guide-header-actions"><button className="header-guide-search" onClick={()=>setSearchOpen(true)} aria-label="搜索全部教程"><Search size={17}/><span>搜索工具和教程…</span><kbd>⌘ K</kbd></button><button className="square-action background-control" onClick={()=>setPaused(v=>!v)} aria-pressed={paused} disabled={reduced} aria-label={paused?'播放全景动画':'暂停全景动画'} title={reduced?'已按系统设置减少动态效果':paused?'播放全景动画':'暂停全景动画'}>{paused?<Play size={16}/>:<Pause size={16}/>}</button><button className="square-action mobile-directory-button" aria-label="打开教程目录" onClick={()=>setMenuOpen(true)}><Menu size={20}/></button></div></div></header>
    <div className="guide-layout"><aside className="guide-sidebar"><Sidebar activeId={article.id} done={done}/></aside><main id="guide-content" className="guide-main" tabIndex={-1}><div className="guide-breadcrumb"><BookOpen size={14}/><span>工具手册</span><ChevronRight size={13}/><span>{categories.find(c=>c.id===article.category)?.name}</span></div>
      <article key={article.id}><div className="article-meta"><span className="article-kind"><span/>{article.type}</span><span>示例课程</span></div><h1 ref={titleRef} tabIndex={-1}>{article.title}</h1><p className="article-description">{article.description}</p><div className="article-actions"><CopyButton text={articleText} label="复制本篇"/><span className="article-reading">{Math.max(2,Math.ceil(article.searchText.length/550))} 分钟阅读</span></div>
      {article.sections.some(s=>s.platform)&&<PlatformTabs value={platform} onChange={setPlatform}/>}
      <div className="guide-sections">{sections.map((section,index)=><section className="guide-section" id={section.id} key={section.id}><div className="guide-section-heading"><span className="section-number mono">{String(index+1).padStart(2,'0')}</span><h2>{section.title}</h2><button onClick={()=>jump(section.id)} className="section-anchor" aria-label={`定位到${section.title}`}>#</button></div><div className="guide-prose"><Markdown>{section.body}</Markdown></div></section>)}</div>
      <div className="article-complete"><div><CheckCircle2 size={22}/><span><strong>{done.includes(article.id)?'这篇已经完成':'照着操作，再检查一次结果'}</strong><small>完成记录保存在当前浏览器</small></span></div><button className={`guide-btn ${done.includes(article.id)?'completed':'primary'}`} onClick={()=>setDone(prev=>{const valid=Array.isArray(prev)?prev:[];return valid.includes(article.id)?valid.filter(x=>x!==article.id):[...valid,article.id];})}>{done.includes(article.id)?<Check size={16}/>:<CheckCircle2 size={16}/>} {done.includes(article.id)?'已完成 · 撤销':'标记本篇完成'}</button></div>
      <div className="article-pagination">{previous?<a href={`#guide/${previous.id}`}><ArrowLeft size={17}/><span><small>上一篇</small><strong>{previous.title}</strong></span></a>:<span/>}{next?<a href={`#guide/${next.id}`}><span><small>下一篇</small><strong>{next.title}</strong></span><ArrowRight size={17}/></a>:<span/>}</div></article>
      <footer className="guide-footer"><span>AI 工具手册 · 按需查阅，动手验证</span><a href="#guide/brief">查看第一课<ArrowUpRight size={12}/></a></footer>
    </main><aside className="guide-toc"><div className="toc-inner"><span className="toc-label">本篇目录</span><nav aria-label="本篇目录">{sections.map(s=><a key={s.id} href={`#guide/${article.id}/${s.id}`} className={currentSection===s.id?'active':''} onClick={e=>{e.preventDefault();jump(s.id);}}>{s.title}</a>)}</nav></div></aside></div>
    {searchOpen&&<SearchDialog onClose={()=>setSearchOpen(false)}/>}{menuOpen&&<Dialog label="教程目录" onClose={()=>setMenuOpen(false)} className="guide-menu-dialog"><div className="mobile-menu-top"><strong>全部教程</strong><button className="square-action" onClick={()=>setMenuOpen(false)} aria-label="关闭教程目录"><X size={21}/></button></div><Sidebar compact activeId={article.id} done={done} onNavigate={()=>setMenuOpen(false)}/></Dialog>}
  </div></MotionConfig>;
}
