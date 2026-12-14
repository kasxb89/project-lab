import TextAudioWorkspace from './TextAudioWorkspace';
import {MessageSquare,AudioLines} from 'lucide-react';
import { useEffect, useState } from 'react';
import { Image as ImageIcon, Menu, PanelLeftClose, PanelLeftOpen, Sparkles, X } from 'lucide-react';
import App from './App';
import CanvasWorkspace from './CanvasWorkspace';
import AssetsWorkspace from './AssetsWorkspace';
import AgentWorkspace from './AgentWorkspace';
import AgentCloudWorkspace from './AgentCloudWorkspace';
import AccountWorkspace from './AccountWorkspace';
import ProcessingWorkspace from './ProcessingWorkspace';
import HomeWorkspace from './HomeWorkspace';
import CreationWorkspace from './CreationWorkspace';
import {creationRouteKey,creationNavigationSkill,creationSkillPath} from './creation-route-context.mjs';
import SignInDialog, { type IdentityStatus } from './SignInDialog';
import { workspaceApi } from './workspace-api';
import { accountApi } from './account-api';
import { workspaceFetch } from './workspace-client.mjs';
import { isAgentChatPath } from './agent-session-state.mjs';
import { IMAGE_NAVIGATION, VIDEO_NAVIGATION, type NavigationSkill } from '../shared/workspace-navigation.mjs';
import './replica.css';
import './shell-parity.css';

type SourceAsset={name:string;path:string;url:string;kind:string};
const SOURCES='/source/';
const NAV=[['home','首页','/'],['agent','Agent','/agent-cloud'],['video','AI视频','/toolbox/video-generation'],['image','AI图片','/toolbox/image-generation'],['canvas','画布','/canvas'],['assets','资产','/assets'],['text','AI文字','/toolbox/text-generation'],['audio','AI音频','/toolbox/audio-generation']];

export default function ReplicaShell({initialIdentity}:{initialIdentity:IdentityStatus & {required?:boolean}}){
  const [path,setPath]=useState(location.pathname+location.search+location.hash);
  const [banner,setBanner]=useState(sessionStorage.getItem('replica.banner')==='shown');
  const [navMenu,setNavMenu]=useState('');
  const [accountModal,setAccountModal]=useState<'recharge'|'profile'|null>(null);
  const [catalog,setCatalog]=useState<SourceAsset[]>([]);
  const [nickname,setNickname]=useState(initialIdentity.authenticated?'我的账户':'本地创作者');
  const [balance,setBalance]=useState<number|null>(null);
  const [profileRevision,setProfileRevision]=useState(0);
  const [identity]=useState(initialIdentity);
  const [signIn,setSignIn]=useState(Boolean(initialIdentity.required&&!initialIdentity.authenticated));
  const [authError,setAuthError]=useState('');
  const [collapsed,setCollapsed]=useState(()=>sessionStorage.getItem('workspace.navigation.collapsed')==='1');
  const pathname=path.split(/[?#]/)[0];
  const navigate=(url:string)=>{if(url===path)return;history.pushState({},'',url);setPath(url);setNavMenu('');};
  useEffect(()=>{
    const pop=()=>setPath(location.pathname+location.search+location.hash);
    window.addEventListener('popstate',pop);
    fetch('/source/catalog.json').then(r=>r.json()).then(setCatalog).catch(()=>{});
    return()=>window.removeEventListener('popstate',pop);
  },[]);
  useEffect(()=>{
    const changed=()=>setProfileRevision(value=>value+1),visible=()=>{if(document.visibilityState==='visible')changed();};
    const events=['account:profile-changed','account:balance-changed','account:auth-changed'];
    events.forEach(event=>window.addEventListener(event,changed));document.addEventListener('visibilitychange',visible);window.addEventListener('focus',changed);
    return()=>{events.forEach(event=>window.removeEventListener(event,changed));document.removeEventListener('visibilitychange',visible);window.removeEventListener('focus',changed);};
  },[]);
  useEffect(()=>{
    let active=true;
    void accountApi.summary().then(value=>{if(active)setBalance(typeof value.balance==='number'&&Number.isFinite(value.balance)?value.balance:null);}).catch(()=>{if(active)setBalance(null);});
    void Promise.allSettled([accountApi.profile(),workspaceApi.records('profile')]).then(([verified,records])=>{
      if(!active)return;
      const local=records.status==='fulfilled'?records.value.find(item=>!item.archived)?.title:'';
      const real=verified.status==='fulfilled'&&verified.value.authenticated?verified.value.nickname?.trim():'';
      setNickname(real||local||(identity.authenticated?'我的账户':'本地创作者'));
    });
    return()=>{active=false;};
  },[pathname,accountModal,identity.ownerId,identity.authenticated,profileRevision]);
  const logout=async()=>{setAuthError('');try{const response=await workspaceFetch('/api/auth/logout',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});if(!response.ok)throw new Error('退出未完成，请重新加载后重试');location.assign('/');}catch(error){setAuthError(error instanceof Error?error.message:'退出未完成，请重试');}};
  const source=(name:string)=>catalog.find(asset=>asset.name===name)?.path||'';
  const sourceIcon=(item:NavigationSkill)=>{
    const exact=catalog.find(asset=>asset.name===item.id+'.jpg'||asset.name===item.id+'.png');
    const category:Record<string,string>={'电商带货':'ecommerce-video','同城到店':'local-store-video','品牌广告':'brand-advertising','剧情短片':'short-drama'};
    return exact?.path||source('scene-entry-'+category[item.category]+'.jpg')||'';
  };
  if(path.split(/[?#]/)[0]==='/login')return <SignInDialog presentation="page" configured={identity.configured} onClose={()=>location.assign('/')} onSignedIn={()=>location.assign('/')}/>;
  if(path.startsWith('/workbench'))return <>
    {identity.required&&!identity.authenticated
      ? <div className="workspace-login-required" role="status">请登录后使用创作工作区。<button onClick={()=>setSignIn(true)}>登录 / 注册</button></div>
      : <App/>}
    {signIn&&<SignInDialog configured={identity.configured} onClose={()=>setSignIn(false)} onSignedIn={()=>location.reload()}/>}
  </>;
  const canvasDetail=pathname.startsWith('/canvas/');
  const creationType=pathname==='/toolbox/image-generation'?'image':pathname==='/toolbox/video-generation'?'video':null;
  const navigation=creationType==='image'?IMAGE_NAVIGATION:VIDEO_NAVIGATION;
  const query=new URLSearchParams(path.split('?')[1]?.split('#')[0]||'');
  const selectedSkill=creationNavigationSkill(query.get('skill')||query.get('skill_pack')||'',creationType==='image')?.id||'';
  const toggleNavigation=()=>setCollapsed(value=>{sessionStorage.setItem('workspace.navigation.collapsed',value?'0':'1');return !value;});
  const navSelected=(icon:string,url:string)=>pathname===url||(icon==='agent'?pathname.startsWith('/agent'):icon==='image'?/image-generation|ecommerce-image-set/.test(pathname):icon==='video'?/video-generation|depth-video-clone|video-quality-enhance|video-watermark-remove|video-subtitle-erase/.test(pathname):url!=='/'&&pathname.startsWith(url));
  const navIcon=(icon:string,url:string)=>SOURCES+'nav-'+icon+(navSelected(icon,url)?'-on':'')+'.svg';
  return <div className={'replica-shell parity-shell '+(!banner?'without-banner':'')+(canvasDetail?' canvas-detail-shell':'')+(creationType&&!collapsed?' with-subnav':'')}>
    {banner&&<div className="replica-banner"><span>新功能</span><span>「角色分身」全新上线，一次创建专属角色，后续创作可复用人物与声音参考。</span><button onClick={()=>navigate('/assets#character')}>立即创建</button><button className="replica-banner-close" aria-label="关闭运营通知" onClick={()=>{sessionStorage.setItem('replica.banner','closed');setBanner(false);}}><X size={18}/></button></div>}
    {!canvasDetail&&<aside className="replica-nav" aria-label="工作台导航">
      <button className="replica-logo" onClick={()=>navigate('/')} aria-label="云枢视频首页" title="云枢视频"><img src="/yunshu-ai-mark.svg" alt="云枢视频"/></button>
      <nav>{NAV.map(([icon,title,url])=><button key={icon} title={title} aria-label={title} aria-current={navSelected(icon,url)?'page':undefined} className={navSelected(icon,url)?'selected':''} onClick={()=>navigate(url)}>{icon==='text'?<MessageSquare size={20}/>:icon==='audio'?<AudioLines size={20}/>:<img src={navIcon(icon,url)} alt=""/>}<span>{title}</span></button>)}</nav>
      <div className="replica-nav-bottom"><button className="replica-nav-balance" title={balance===null?'余额暂不可用':'可用积分 '+balance.toFixed(2)} aria-label={balance===null?'余额暂不可用，查看我的积分':'可用积分 '+balance.toFixed(2)+'，查看我的积分'} onClick={()=>navigate('/account')}>{balance===null?'—':balance.toFixed(2)}</button><button className="replica-nav-subscribe" onClick={()=>{setNavMenu('');setAccountModal('recharge');}}>充值</button><button className="replica-user" title={nickname} aria-label={nickname+'，打开账户菜单'} aria-expanded={navMenu==='user'} onClick={()=>setNavMenu(value=>value==='user'?'':'user')}><img src={SOURCES+'7e4281c537820b49.png'} alt=""/></button></div>
    </aside>}
    {creationType&&!collapsed&&<aside className="workspace-navigation" aria-label={creationType==='image'?'AI 图片分类导航':'AI 视频分类导航'}>
      <header><h2>{creationType==='image'?'AI 图片':'AI 视频'}</h2><button aria-label="收起分类面板" title="收起面板" onClick={toggleNavigation}><PanelLeftClose size={17}/></button></header>
      <div className="workspace-navigation-scroll">{[...new Set(navigation.map(item=>item.category))].map(category=><section key={category}><h3>{category}</h3>{navigation.filter(item=>item.category===category).map(item=><button key={item.id} className={selectedSkill===item.id?'selected':''} aria-pressed={selectedSkill===item.id} onClick={()=>navigate(creationSkillPath(path,item.id,creationType==='image'))}>{sourceIcon(item)?<img src={sourceIcon(item)} alt=""/>:<ImageIcon size={26}/>}<span><strong>{item.name}</strong><small>{item.description}</small></span></button>)}</section>)}</div>
    </aside>}
    {creationType&&collapsed&&<button className="workspace-navigation-open" aria-label="展开分类面板" onClick={toggleNavigation}><PanelLeftOpen size={17}/></button>}
    <main className="replica-main" key={identity.ownerId||'local'}>
      {identity.required&&!identity.authenticated&&<div className="workspace-login-required" role="status">请登录后使用创作工作区。<button onClick={()=>setSignIn(true)}>登录 / 注册</button></div>}
      {pathname==='/toolbox/text-generation'||pathname==='/toolbox/audio-generation'?<TextAudioWorkspace key={pathname} kind={pathname.includes('audio-')?'audio':'text'}/>:path==='/'?<HomeWorkspace onNavigate={navigate} source={source}/>:pathname.startsWith('/canvas')?<CanvasWorkspace onNavigate={navigate}/>:pathname.startsWith('/assets')?<AssetsWorkspace path={path} onNavigate={navigate}/>:isAgentChatPath(pathname)?<AgentCloudWorkspace path={path} onNavigate={navigate}/>:pathname.startsWith('/agent')?<AgentWorkspace/>:pathname.startsWith('/tools')?<ToolIndex navigate={navigate}/>:pathname.startsWith('/account')?<AccountPanel/>:pathname==='/terms'||pathname==='/privacy'?<InformationPage path={pathname}/>:pathname.startsWith('/editor')||/video-quality-enhance|video-watermark-remove|video-subtitle-erase/.test(pathname)?<ProcessingWorkspace path={path} onNavigate={navigate}/>:<CreationWorkspace key={creationRouteKey(path)} path={path} source={source} navigate={navigate}/>}
    </main>
    {!canvasDetail&&<nav className="replica-mobile-nav" aria-label="移动端导航">{[NAV[0],NAV[2],NAV[3],NAV[5]].map(([icon,title,url])=><button key={icon} aria-current={navSelected(icon,url)?'page':undefined} onClick={()=>navigate(url)}><img src={navIcon(icon,url)} alt=""/>{title}</button>)}<button aria-label="打开账户菜单" onClick={()=>setNavMenu(value=>value==='user'?'':'user')}><img src={SOURCES+'252a2ad5aade2834.svg'} alt=""/>我的</button></nav>}
    {accountModal&&<AccountWorkspace initialModal={accountModal} overlayOnly onClose={()=>setAccountModal(null)}/>}
    {signIn&&<SignInDialog configured={identity.configured} onClose={()=>setSignIn(false)} onSignedIn={()=>location.reload()}/>}
    {navMenu&&<><button className="replica-nav-dismiss" aria-label="关闭账户菜单" onClick={()=>setNavMenu('')}/><div className="replica-nav-popover menu-user"><header><strong>{nickname}</strong><small>{identity.authenticated?'已登录':'本地工作区'}</small></header>{!identity.authenticated&&<button onClick={()=>{setNavMenu('');setSignIn(true);}}>登录 / 注册</button>}<button onClick={()=>navigate('/account')}>我的积分与用量</button><button onClick={()=>{setNavMenu('');setAccountModal('recharge');}}>充值</button><button onClick={()=>{setNavMenu('');setAccountModal('profile');}}>个人信息</button><button onClick={()=>navigate('/account/invoices')}>发票管理</button><hr/><button onClick={()=>navigate('/terms')}>服务协议</button><button onClick={()=>navigate('/privacy')}>隐私协议</button><button onClick={()=>navigate('/tools')}><Menu size={14}/>全部创作工具</button>{identity.authenticated&&<button onClick={()=>void logout()}>退出登录</button>}{authError&&<p role="alert">{authError}</p>}</div></>}
  </div>;
}

function ToolIndex({navigate}:{navigate:(path:string)=>void}){return <div className="replica-tool-index"><h1>创作工具</h1>{[['AI文字','/toolbox/text-generation'],['AI音频','/toolbox/audio-generation'],['深度复刻','/toolbox/depth-video-clone'],['分镜复刻工作台','/workbench'],['AI 图片','/toolbox/image-generation'],['AI 视频','/toolbox/video-generation'],['商详套图','/toolbox/ecommerce-image-set'],['Agent','/agent-cloud'],['画布','/canvas'],['剪辑台','/editor'],['画质增强','/toolbox/video-quality-enhance'],['水印擦除','/toolbox/video-watermark-remove'],['字幕擦除','/toolbox/video-subtitle-erase'],['角色分身','/assets#character']].map(([name,path])=><button key={path} onClick={()=>navigate(path)}><Sparkles size={20}/>{name}</button>)}</div>;}
function AccountPanel(){return <AccountWorkspace path={location.pathname} onNavigate={url=>{history.pushState({},'',url);window.dispatchEvent(new PopStateEvent('popstate'));}}/>;}
function InformationPage({path}:{path:string}){const privacy=path==='/privacy';return <section className="replica-information"><h1>{privacy?'隐私协议':'服务协议'}</h1><p>项目、素材、草稿和任务记录保存在当前工作区。点击真实生成时，选中的素材和提示词会发送到所配置的模型服务商，模型用量与费用以服务商账单为准。</p><p>本地资料不等同于已验证的登录账户。支付、短信与邮件功能需要配置对应渠道后启用。摄像头和麦克风只在主动选择录制时申请使用。</p><p>界面参考来源：<a target="_blank" rel="noreferrer" href={'https://maolong.da-ai.cc'+path}>查看原站{privacy?'隐私政策':'服务协议'}</a>。</p></section>;}
