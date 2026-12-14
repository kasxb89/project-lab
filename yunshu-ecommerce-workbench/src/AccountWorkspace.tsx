import { PaymentCheckout } from './PaymentCheckout';
import { RechargeAmountForm, RechargeOrderDetails } from './RechargeAmountForm';
import { accountOrderMatchesIntent, mergeAccountOrder, mergeAccountOrders, orderCreationRejected } from './account-payment-state.mjs';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowLeft, ChevronLeft, CreditCard, FileText, Pencil, Plus, RefreshCw, Trash2, UserRound, X } from 'lucide-react';
import { workspaceApi, type CreativeTask, type WorkspaceRecord } from './workspace-api';
import { accountApi, AccountApiError, checkoutUrl, eligibleOrder, terminalInvoice, terminalOrder, type AccountClientSource, type AccountInvoice, type AccountLedger, type AccountOffer, type AccountOffers, type AccountOrder, type AccountSummary, type ContactChannel, type CreditReservation, type InvoiceIntent, type OrderIntent, type VerifiedAccountProfile } from './account-api';
import './account.css';

type ModalName = 'plans' | 'recharge' | 'redeem' | 'review' | 'invoice-request' | 'invoice-title' | 'profile' | 'bind-contact' | 'contact' | null;
export interface AccountWorkspaceProps { path?:string; onNavigate?:(path:string)=>void; initialModal?:Exclude<ModalName,null>; overlayOnly?:boolean; onClose?:()=>void; }
type Offer = AccountOffer;
type InvoiceDraft = { customerType: 'company' | 'personal'; invoiceType: 'normal' | 'special'; name: string; taxId: string; email: string; bank: string; bankAccount: string; address: string; phone: string; isDefault: boolean };
const ledgerTypes = ['全部','消耗','积分退回','积分充值','佣金兑换积分','积分失效','充值卡制卡扣款','充值卡兑换入账','充值卡积分归还','退款/撤销扣回','迁出'];
const ledgerTools = ['全部工具','对话 Token','智能编导','视频生成','视频片段重拍','图片生成','视频拆条','字幕擦除','画质增强','提示词生成'];
const taskTools: Record<string,string> = { image:'图片生成','image-set':'一键商详',video:'视频生成',clone:'多素材复刻',director:'智能编导',chat:'Agent',prompt:'提示词生成',quality:'画质增强',erase:'区域擦除',editor:'剪辑导出',frames:'真实抽帧','face-privacy':'局部隐私模糊','action-reference':'运动参考' };
const taskStatuses: Record<string,string> = { queued:'排队中',running:'执行中',succeeded:'已完成',failed:'失败',cancelled:'已取消' };
const emptyInvoice = (): InvoiceDraft => ({ customerType:'company',invoiceType:'normal',name:'',taxId:'',email:'',bank:'',bankAccount:'',address:'',phone:'',isDefault:false });
const displayDate = (date:string) => new Date(date).toLocaleString('zh-CN', { hour12:false });
const credits=(value?:number)=>typeof value==='number'&&Number.isFinite(value)?value.toFixed(2):'—';
const cents=(value?:number)=>value===undefined?'—':(value/100).toFixed(2);
const clientSources:AccountClientSource[]=['web','miniapp','unknown'];
const clientSourceLabel=(source?:AccountClientSource)=>source==='web'?'Web':source==='miniapp'?'小程序':'历史 / 未知';
const orderLabels:Record<AccountOrder['status'],string>={creating:'正在创建',pending:'等待付款',creation_unknown:'创建结果待确认',paid:'已支付',cancelled:'已取消',failed:'创建失败'};
const invoiceLabels:Record<AccountInvoice['status'],string>={creating:'正在申请',pending:'开票中',creation_unknown:'申请结果待确认',issued:'已开票',failed:'开票失败'};
const ledgerLabels:Record<AccountLedger['type'],string>={subscription:'积分充值',recharge:'积分充值',redeem:'充值卡兑换入账',expire:'积分失效',consume:'消耗',refund:'积分退回'};
const reservationLabels:Record<CreditReservation['status'],string>={reserved:'任务预占中',review:'待核对',settled:'已结算',refunded:'积分已退回'};
const reservationReasons:Record<string,string>={native_duration_unverified:'成片时长尚未核对',submission_unknown:'上游提交结果待核对',submitted_or_partial:'上游任务或部分产物待核对',not_submitted:'未提交上游，积分已退回'};
const paymentNames:Record<string,string>={wechat:'微信支付',wechat_native:'微信支付',wxpay:'微信收银台',alipay:'支付宝'};
function readIntent<T>(key:string):T|null {let value:string|null=null;try{value=localStorage.getItem(key);}catch{}if(!value)try{value=sessionStorage.getItem(key);}catch{}try{const result=JSON.parse(value||'null');return result&&typeof result.idempotencyKey==='string'?result as T:null;}catch{return null;}}
function storeIntent(key:string,value:unknown):void {const text=value?JSON.stringify(value):null;try{if(text)localStorage.setItem(key,text);else localStorage.removeItem(key);try{sessionStorage.removeItem(key);}catch{}return;}catch{}try{if(text)sessionStorage.setItem(key,text);else sessionStorage.removeItem(key);}catch{if(value)throw new Error('无法保存订单核对信息，请允许浏览器存储后再提交。');}}

function Dialog({title,children,onClose,className='',footer}:{title:string;children:ReactNode;onClose:()=>void;className?:string;footer?:ReactNode}) {
  const element = useRef<HTMLElement>(null);
  const closeRef = useRef(onClose);closeRef.current=onClose;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const oldOverflow = document.body.style.overflow; document.body.style.overflow = 'hidden';
    element.current?.focus();
    const keyboard = (event:KeyboardEvent) => {
      if (event.key === 'Escape') closeRef.current();
      if (event.key === 'Tab' && element.current) {
        const nodes = [...element.current.querySelectorAll<HTMLElement>('button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),a[href]')];
        if (!nodes.length) { event.preventDefault(); return; }
        const first=nodes[0],last=nodes[nodes.length-1];
        if (event.shiftKey && (document.activeElement===first || document.activeElement===element.current)) { event.preventDefault();last.focus(); }
        else if (!event.shiftKey && (document.activeElement===last || document.activeElement===element.current)) { event.preventDefault();first.focus(); }
      }
    };
    document.addEventListener('keydown',keyboard);
    return () => { document.body.style.overflow=oldOverflow;document.removeEventListener('keydown',keyboard);previous?.focus(); };
  }, []);
  return <div className="ac-backdrop" onClick={onClose}><section ref={element} tabIndex={-1} className={'ac-modal '+className} role="dialog" aria-modal="true" aria-label={title} onClick={event=>event.stopPropagation()}><header><h2>{title}</h2><button type="button" className="ac-icon-button" aria-label={`关闭${title}`} onClick={onClose}><X size={19}/></button></header><div className="ac-modal-body">{children}</div>{footer&&<footer>{footer}</footer>}</section></div>;
}

function BindContactDialog({channel,profile,onClose,onBound}:{channel:ContactChannel;profile:VerifiedAccountProfile|null;onClose:()=>void;onBound:(value:VerifiedAccountProfile)=>void}) {
  const label=channel==='email'?'邮箱':'手机号';
  const [destination,setDestination]=useState(''),[code,setCode]=useState(''),[challenge,setChallenge]=useState<{id:string;destination:string}|null>(null);
  const [busy,setBusy]=useState<'send'|'verify'|''>(''),[error,setError]=useState(''),[notice,setNotice]=useState(''),[deadline,setDeadline]=useState(0),[time,setTime]=useState(Date.now());
  const mounted=useRef(true),mutation=useRef(false),firstInput=useRef<HTMLInputElement>(null),remaining=Math.max(0,Math.ceil((deadline-time)/1000));
  const available=Boolean(profile?.authenticated&&profile.configured);
  const normalized=channel==='email'?destination.trim().toLowerCase():destination.trim();
  const validDestination=channel==='email'?/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized):/^(?:1[3-9]\d{9}|\+[1-9]\d{7,14})$/.test(normalized.replace(/[\s()-]/g,''));
  useEffect(()=>{mounted.current=true;firstInput.current?.focus();const timer=setInterval(()=>setTime(Date.now()),1000);return()=>{mounted.current=false;clearInterval(timer);};},[]);
  const dismiss=()=>{if(!mutation.current)onClose();};
  const changeDestination=(value:string)=>{setDestination(value);setChallenge(null);setCode('');setError('');setNotice('');};
  async function send(){
    if(mutation.current||!available||!validDestination||remaining)return;mutation.current=true;setBusy('send');setError('');setNotice('');setChallenge(null);
    try{
      const result=await accountApi.sendLinkCode(channel,normalized);if(!mounted.current)return;
      setChallenge({id:result.challengeId,destination:normalized});setDeadline(Date.now()+result.retryAfter*1000);setTime(Date.now());setNotice(`验证码已发送，请查看${channel==='email'?'邮箱':'短信'}。`);
    }catch(cause){if(mounted.current){if(cause instanceof AccountApiError&&cause.retryAfter){setDeadline(Date.now()+cause.retryAfter*1000);setTime(Date.now());}setError(cause instanceof Error?cause.message:'验证码发送失败，请稍后重试。');}}
    finally{mutation.current=false;if(mounted.current)setBusy('');}
  }
  async function verify(event:FormEvent){
    event.preventDefault();if(mutation.current||!available)return;
    if(!challenge||challenge.destination!==normalized){setError(`请先获取当前${label}的验证码。`);return;}
    if(!/^\d{6}$/.test(code)){setError('请输入六位验证码。');return;}
    mutation.current=true;setBusy('verify');setError('');
    try{const value=await accountApi.verifyLink(challenge.id,code);if(mounted.current)onBound(value);}
    catch(cause){if(mounted.current)setError(cause instanceof Error?cause.message:'绑定未完成，请重新核对验证码。');}
    finally{mutation.current=false;if(mounted.current)setBusy('');}
  }
  return <Dialog title={'绑定'+label} className="ac-bind-modal" onClose={dismiss}>
    <p className="ac-bind-description">绑定后可使用{channel==='email'?'邮箱':'手机'}验证码登录当前账号。</p>
    <form onSubmit={event=>void verify(event)}>
      <input ref={firstInput} aria-label={'绑定'+label} type={channel==='email'?'email':'tel'} autoComplete={channel==='email'?'email':'tel'} placeholder={'请输入'+label} value={destination} maxLength={channel==='email'?254:30} disabled={!!busy} onChange={event=>changeDestination(event.target.value)}/>
      <div className="ac-bind-code"><input aria-label="绑定验证码" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} placeholder="请输入验证码" value={code} disabled={!!busy} onChange={event=>setCode(event.target.value.replace(/\D/g,'').slice(0,6))}/><button type="button" disabled={!!busy||!available||!validDestination||remaining>0} onClick={()=>void send()}>{busy==='send'?'发送中…':remaining?`${remaining}s 后重新获取`:'获取验证码'}</button></div>
      {!profile?.authenticated?<p className="ac-bind-notice" role="status">请先登录账号，再绑定{label}。</p>:!profile.configured?<p className="ac-bind-notice" role="status">验证码发送渠道尚未配置，配置后可完成绑定。</p>:null}
      {error&&<p className="ac-error" role="alert">{error}</p>}{notice&&!error&&<p className="ac-bind-notice" role="status">{notice}</p>}
      <div className="ac-bind-footer"><button className="ac-button dark" disabled={!!busy||!available||!challenge||challenge.destination!==normalized||code.length!==6}>{busy==='verify'?'正在绑定…':'确认绑定'}</button></div>
    </form>
  </Dialog>;
}

export default function AccountWorkspace({path='/account',onNavigate,initialModal,overlayOnly=false,onClose}:AccountWorkspaceProps) {
  const [currentPath,setCurrentPath] = useState(path),[modal,setModal] = useState<ModalName>(initialModal==='plans'?'recharge':initialModal||null);
  const [tasks,setTasks] = useState<CreativeTask[]>([]),[titles,setTitles] = useState<WorkspaceRecord[]>([]),[profiles,setProfiles] = useState<WorkspaceRecord[]>([]);
  const [loading,setLoading] = useState(true),[busy,setBusy] = useState(false),[error,setError] = useState(''),[notice,setNotice] = useState('');
  const [ledgerType,setLedgerType] = useState('全部'),[ledgerTool,setLedgerTool] = useState('全部工具'),[invoiceTab,setInvoiceTab] = useState<'records'|'titles'>('records');
  const [usageStatus,setUsageStatus] = useState('all'),[usageTool,setUsageTool] = useState('all');
  const [amountInput,setAmountInput] = useState(''),[reviewOffer,setReviewOffer] = useState<Offer|null>(null),[accepted,setAccepted] = useState(false),[paymentStyle,setPaymentStyle] = useState('wechat');
  const [cardCode,setCardCode] = useState(''),[editingTitle,setEditingTitle] = useState<WorkspaceRecord|null>(null),[invoice,setInvoice] = useState<InvoiceDraft>(emptyInvoice());
  const [nickname,setNickname] = useState(''),[nicknameDraft,setNicknameDraft]=useState(''),[editingNickname,setEditingNickname]=useState(false);
  const [verifiedProfile,setVerifiedProfile]=useState<VerifiedAccountProfile|null>(null),[profileError,setProfileError]=useState(''),[profileLoading,setProfileLoading]=useState(true),[linkChannel,setLinkChannel]=useState<ContactChannel>('email');
  const [summary,setSummary]=useState<AccountSummary|null>(null),[offers,setOffers]=useState<AccountOffers>({subscriptions:[],recharges:[],paymentMethods:[],paymentConfigured:false}),[ledger,setLedger]=useState<AccountLedger[]>([]),[orders,setOrders]=useState<AccountOrder[]>([]),[invoiceRecords,setInvoiceRecords]=useState<AccountInvoice[]>([]);
  const [activeOrder,setActiveOrder]=useState<AccountOrder|null>(null),[activeInvoice,setActiveInvoice]=useState<AccountInvoice|null>(null),[selectedOrderIds,setSelectedOrderIds]=useState<string[]>([]),[invoiceTitleId,setInvoiceTitleId]=useState('');
  const [pendingOrder,setPendingOrder]=useState<OrderIntent|null>(null),[pendingInvoice,setPendingInvoice]=useState<InvoiceIntent|null>(null);
  const [reservations,setReservations]=useState<CreditReservation[]|null>(null),[reservationError,setReservationError]=useState('');
  const mounted=useRef(true),mutation=useRef(false),pendingOrderRef=useRef(pendingOrder),pendingInvoiceRef=useRef(pendingInvoice),owner=useRef(''),commerceRevision=useRef(0),profileRevision=useRef(0);
  const orderStates=useRef(new Map<string,AccountOrder>()),orderSubmission=useRef<{ownerId:string;requestId:string}|null>(null);
  const paymentReady=Boolean(summary?.paymentConfigured&&offers.paymentConfigured&&offers.paymentMethods.length);
  const intentKey=(kind:'order'|'invoice')=>'account.'+encodeURIComponent(owner.current)+'.pending-'+kind;
  function rememberOrder(value:OrderIntent|null){storeIntent(intentKey('order'),value);pendingOrderRef.current=value;setPendingOrder(value);window.dispatchEvent(new CustomEvent('account:pending-changed',{detail:owner.current}));}
  function rememberInvoice(value:InvoiceIntent|null){storeIntent(intentKey('invoice'),value);pendingInvoiceRef.current=value;setPendingInvoice(value);window.dispatchEvent(new CustomEvent('account:pending-changed',{detail:owner.current}));}
  function applyOrder(order:AccountOrder){
    if(!mounted.current)return;order=mergeAccountOrder(orderStates.current.get(order.id),order);orderStates.current.set(order.id,order);setActiveOrder(order);setReviewOffer(order.offer);setOrders(list=>mergeAccountOrders(orderStates.current,[...list,order]));
    const intent=pendingOrderRef.current;if(intent&&(intent.idempotencyKey===order.clientRequestId||intent.orderId===order.id)){
      if(terminalOrder(order))rememberOrder(null);else if(intent.orderId!==order.id)rememberOrder({...intent,orderId:order.id});
    }
    return order;
  }
  function applyInvoice(value:AccountInvoice){
    if(!mounted.current)return;setActiveInvoice(value);setInvoiceRecords(list=>[value,...list.filter(item=>item.id!==value.id)]);
    const intent=pendingInvoiceRef.current;if(intent&&(intent.idempotencyKey===value.clientRequestId||intent.invoiceId===value.id)){
      if(terminalInvoice(value))rememberInvoice(null);else if(intent.invoiceId!==value.id)rememberInvoice({...intent,invoiceId:value.id});
    }
  }
  async function refreshCommerce(){
    const revision=++commerceRevision.current;
    const [account,catalog,entries,purchasesResult,invoices,reservationResult]=await Promise.all([accountApi.summary(),accountApi.offers(),accountApi.ledger(),accountApi.orders(),accountApi.invoices(),Promise.allSettled([accountApi.reservations()]).then(results=>results[0])]);
    if(!mounted.current||commerceRevision.current!==revision)return;
    if(owner.current!==account.ownerId){orderStates.current.clear();if(orderSubmission.current){orderSubmission.current=null;mutation.current=false;setBusy(false);}owner.current=account.ownerId;pendingOrderRef.current=readIntent<OrderIntent>(intentKey('order'));pendingInvoiceRef.current=readIntent<InvoiceIntent>(intentKey('invoice'));setPendingOrder(pendingOrderRef.current);setPendingInvoice(pendingInvoiceRef.current);setActiveOrder(null);setActiveInvoice(null);setReviewOffer(null);}
    const purchases=mergeAccountOrders(orderStates.current,purchasesResult);
    setSummary(account);setOffers(catalog);setLedger(entries);setOrders(purchases);setInvoiceRecords(invoices);setPaymentStyle(current=>catalog.paymentMethods.includes(current)?current:catalog.paymentMethods[0]||'');
    if(reservationResult.status==='fulfilled'){setReservations(reservationResult.value);setReservationError('');}else{setReservations(null);setReservationError(reservationResult.reason instanceof Error?reservationResult.reason.message:'暂时无法读取预占记录');}
    const orderIntent=pendingOrderRef.current,invoiceIntent=pendingInvoiceRef.current;
    const previous=orderIntent&&purchases.find(order=>accountOrderMatchesIntent(order,orderIntent));if(previous)applyOrder(previous);
    const previousInvoice=invoiceIntent&&invoices.find(value=>value.clientRequestId===invoiceIntent.idempotencyKey||value.id===invoiceIntent.invoiceId);if(previousInvoice)applyInvoice(previousInvoice);
  }
  useEffect(()=>setCurrentPath(path),[path]);
  useEffect(()=>{if(initialModal)setModal(initialModal==='plans'?'recharge':initialModal);},[initialModal]);
  async function refresh() {
    setLoading(true);setError('');
    try {
      const [taskResult,titleResult,profileResult,commerceResult] = await Promise.allSettled([workspaceApi.tasks(),workspaceApi.records('invoice-title'),workspaceApi.records('profile'),refreshCommerce()]);
      if(!mounted.current)return;
      if(taskResult.status==='fulfilled')setTasks(taskResult.value);
      if(titleResult.status==='fulfilled')setTitles(titleResult.value);
      if(profileResult.status==='fulfilled'){const records=profileResult.value.filter(item=>!item.archived);setProfiles(records);setNickname(records[0]?.title||'');}
      const failure=[taskResult,titleResult,profileResult,commerceResult].find(result=>result.status==='rejected');if(failure?.status==='rejected')throw failure.reason;
    } catch(cause) {setError(cause instanceof Error?cause.message:'无法读取账户资料');}
    finally {if(mounted.current)setLoading(false);}
  }
  useEffect(()=>{mounted.current=true;void refresh();return()=>{mounted.current=false;};},[]);
  async function refreshProfile(){
    const revision=++profileRevision.current;
    try{const value=await accountApi.profile();if(mounted.current&&profileRevision.current===revision){setVerifiedProfile(value);setProfileError('');}}
    catch(cause){if(mounted.current&&profileRevision.current===revision)setProfileError(cause instanceof Error?cause.message:'暂时无法读取已验证的账户信息。');}
    finally{if(mounted.current&&profileRevision.current===revision)setProfileLoading(false);}
  }
  useEffect(()=>{void refreshProfile();const reload=()=>void refreshProfile();window.addEventListener('account:auth-changed',reload);window.addEventListener('focus',reload);return()=>{profileRevision.current++;window.removeEventListener('account:auth-changed',reload);window.removeEventListener('focus',reload);};},[]);
  useEffect(()=>{
    const pendingChanged=(event:Event)=>{if(!owner.current||event instanceof CustomEvent&&event.detail!==owner.current)return;pendingOrderRef.current=readIntent<OrderIntent>(intentKey('order'));pendingInvoiceRef.current=readIntent<InvoiceIntent>(intentKey('invoice'));setPendingOrder(pendingOrderRef.current);setPendingInvoice(pendingInvoiceRef.current);};
    const reload=()=>{void refreshCommerce().catch(cause=>{if(mounted.current)setError((cause as Error).message);});};
    const stored=(event:StorageEvent)=>{if(event.key?.startsWith('account.'+encodeURIComponent(owner.current)+'.')){pendingChanged(event);reload();}};
    window.addEventListener('account:pending-changed',pendingChanged);window.addEventListener('account:balance-changed',reload);window.addEventListener('account:auth-changed',reload);window.addEventListener('focus',reload);window.addEventListener('storage',stored);
    return()=>{window.removeEventListener('account:pending-changed',pendingChanged);window.removeEventListener('account:balance-changed',reload);window.removeEventListener('account:auth-changed',reload);window.removeEventListener('focus',reload);window.removeEventListener('storage',stored);};
  },[]);
  useEffect(()=>{
    if(!tasks.some(task=>['queued','running'].includes(task.status)))return;
    const timer=window.setInterval(()=>{void workspaceApi.tasks().then(setTasks).catch(()=>{});},2500);return()=>window.clearInterval(timer);
  },[tasks]);
  const hasOpenReservations=reservations?.some(item=>['reserved','review'].includes(item.status));
  useEffect(()=>{if(!hasOpenReservations)return;let alive=true,running=false;const timer=setInterval(()=>{if(!alive||running||document.hidden||mutation.current)return;running=true;void refreshCommerce().catch(()=>{}).finally(()=>{running=false;});},5000);return()=>{alive=false;clearInterval(timer);};},[hasOpenReservations]);
  const navigate = (next:string) => {setCurrentPath(next);setError('');setNotice('');onNavigate?.(next);};
  const open = (next:ModalName) => {setError('');setNotice('');setEditingNickname(false);setModal(next==='plans'?'recharge':next);if(next==='profile')void refreshProfile();};
  const close = () => {setModal(null);onClose?.();};
  const isInvoices = currentPath.includes('/invoices'),isProfile = currentPath.includes('/profile');
  function resumePendingOrder(){
    const pending=pendingOrderRef.current,requestOwner=owner.current;if(!pending)return;
    const previous=orders.find(order=>accountOrderMatchesIntent(order,pending));
    setActiveOrder(previous||null);setReviewOffer(previous?.offer||null);open('review');
    void checkOrder(true).catch(cause=>{if(mounted.current&&owner.current===requestOwner&&pendingOrderRef.current?.idempotencyKey===pending.idempotencyKey)setError(cause instanceof Error?cause.message:'暂时无法核对原订单');});
  }
  const beginReview = (offer:Offer) => {if(pendingOrderRef.current){resumePendingOrder();return;}setReviewOffer(offer);setActiveOrder(null);setAccepted(false);open('review');};
  async function checkOrder(silent=false){
    const intent=pendingOrderRef.current,requestOwner=owner.current;if(!intent)return;
    const value=intent.orderId?await accountApi.order(intent.orderId):(await accountApi.orders()).find(order=>order.clientRequestId===intent.idempotencyKey);
    if(!mounted.current||owner.current!==requestOwner||pendingOrderRef.current?.idempotencyKey!==intent.idempotencyKey)return;
    if(!value){if(!silent)setNotice('支付请求结果仍待确认，已保留原请求；请稍后继续查询。');return;}
    if(!accountOrderMatchesIntent(value,intent))throw new Error('订单与已保存的原请求不一致，请继续核对原订单。');
    const confirmed=applyOrder(value);if(confirmed&&terminalOrder(confirmed)){await refreshCommerce();if(mounted.current&&owner.current===requestOwner){window.dispatchEvent(new Event('account:balance-changed'));if(!pendingOrderRef.current)setNotice(confirmed.status==='paid'?'支付已由服务端确认，积分余额已刷新。':confirmed.error||orderLabels[confirmed.status]);}}
  }
  async function checkInvoice(silent=false){
    const intent=pendingInvoiceRef.current,requestOwner=owner.current;if(!intent)return;
    const value=intent.invoiceId?await accountApi.invoice(intent.invoiceId):(await accountApi.invoices()).find(item=>item.clientRequestId===intent.idempotencyKey);
    if(!mounted.current||owner.current!==requestOwner||pendingInvoiceRef.current?.idempotencyKey!==intent.idempotencyKey)return;
    if(!value){if(!silent)setNotice('开票请求结果仍待确认，已保留原请求；请稍后继续查询。');return;}
    applyInvoice(value);if(terminalInvoice(value)){await refreshCommerce();window.dispatchEvent(new Event('account:balance-changed'));if(mounted.current)setNotice(value.status==='issued'?'发票已开具，可在开票记录中查看。':value.error||'开票失败，请查看申请记录。');}
  }
  useEffect(()=>{
    if(!pendingOrder&&!pendingInvoice)return;let alive=true,running=false;
    const poll=async()=>{if(running||!alive||mutation.current)return;running=true;try{const results=await Promise.allSettled([pendingOrderRef.current?checkOrder(true):Promise.resolve(),pendingInvoiceRef.current?checkInvoice(true):Promise.resolve()]);if(alive){const failure=results.find(result=>result.status==='rejected');if(failure?.status==='rejected')setError(failure.reason instanceof Error?failure.reason.message:'暂时无法查询业务状态，请稍后重试');}}finally{running=false;}};
    void poll();const timer=setInterval(()=>void poll(),2500);return()=>{alive=false;clearInterval(timer);};
  },[pendingOrder?.idempotencyKey,pendingOrder?.orderId,pendingInvoice?.idempotencyKey,pendingInvoice?.invoiceId]);
  async function pay(){
    if(mutation.current||!reviewOffer||!accepted||!paymentReady||pendingOrderRef.current)return;
    if(reviewOffer.kind!=='recharge'||!Number.isSafeInteger(reviewOffer.amount)||reviewOffer.amount<1||reviewOffer.amount>10000000||reviewOffer.id!=='recharge-custom-'+reviewOffer.amount||reviewOffer.currency!=='CNY'||reviewOffer.credits!==reviewOffer.amount*10){setError('充值金额尚未确认，请重新输入。');return;}
    const requestOwner=owner.current,intent:OrderIntent={idempotencyKey:crypto.randomUUID(),amount:(reviewOffer.amount/100).toFixed(2),paymentMethod:paymentStyle},operation={ownerId:requestOwner,requestId:intent.idempotencyKey};
    const isOperationCurrent=()=>mounted.current&&owner.current===requestOwner&&orderSubmission.current===operation;
    const isCurrent=()=>isOperationCurrent()&&pendingOrderRef.current?.idempotencyKey===intent.idempotencyKey;
    orderSubmission.current=operation;mutation.current=true;setBusy(true);setError('');let remembered=false;
    try{rememberOrder(intent);remembered=true;const order=await accountApi.createOrder(intent);if(!isCurrent())return;if(!accountOrderMatchesIntent(order,intent))throw new Error('订单返回与原购买请求不一致，请查询原订单核对。');applyOrder(order);await refreshCommerce();}
    catch(cause){
      if(!isOperationCurrent()||remembered&&!isCurrent())return;
      if(cause instanceof AccountApiError&&cause.data.order&&typeof cause.data.order==='object'&&accountOrderMatchesIntent(cause.data.order as AccountOrder,intent))applyOrder(cause.data.order as AccountOrder);
      else if(orderCreationRejected(cause)){rememberOrder(null);remembered=false;}
      setError((cause instanceof Error?cause.message:'创建订单失败')+(remembered?' 已保留本次请求，只查询原订单，不会自动重复下单。':''));
      if(remembered)void checkOrder(true).catch(()=>{});
    }
    finally{if(orderSubmission.current===operation){orderSubmission.current=null;mutation.current=false;if(mounted.current&&owner.current===requestOwner)setBusy(false);}}
  }
  async function restorePendingOrder(){
    const saved=pendingOrderRef.current;
    if(mutation.current||!saved||saved.orderId||activeOrder||!paymentReady)return;
    const intent=structuredClone(saved),requestOwner=owner.current,operation={ownerId:requestOwner,requestId:intent.idempotencyKey};
    const isCurrent=()=>mounted.current&&owner.current===requestOwner&&orderSubmission.current===operation&&pendingOrderRef.current?.idempotencyKey===intent.idempotencyKey;
    orderSubmission.current=operation;mutation.current=true;setBusy(true);setError('');
    try{
      let order=(await accountApi.orders()).find(value=>value.clientRequestId===intent.idempotencyKey);
      if(!isCurrent())return;
      // Only an explicit user action reaches this POST, retaining the original
      // amount/method/key. Existing accepted requests replay their frozen order.
      if(!order)order=await accountApi.createOrder(intent);
      if(!isCurrent())return;
      if(!accountOrderMatchesIntent(order,intent))throw new Error('订单与已保存的原请求不一致，请继续核对原订单。');
      applyOrder(order);await refreshCommerce();
    }catch(cause){
      if(!isCurrent())return;
      if(cause instanceof AccountApiError&&cause.data.order&&typeof cause.data.order==='object'&&accountOrderMatchesIntent(cause.data.order as AccountOrder,intent))applyOrder(cause.data.order as AccountOrder);
      else if(orderCreationRejected(cause)){rememberOrder(null);setReviewOffer(null);setModal('recharge');}
      setError((cause instanceof Error?cause.message:'原充值请求恢复结果未确认')+(pendingOrderRef.current?' 已保留原请求，请继续查询原订单。':''));
    }finally{if(orderSubmission.current===operation){orderSubmission.current=null;mutation.current=false;if(mounted.current&&owner.current===requestOwner)setBusy(false);}}
  }
  function continueOrder(order:AccountOrder){
    if(pendingOrderRef.current&&!accountOrderMatchesIntent(order,pendingOrderRef.current)){resumePendingOrder();setNotice('请先核对上次支付请求，避免遗失待确认订单。');return;}
    try{rememberOrder({idempotencyKey:order.clientRequestId,...(order.offer.kind==='recharge'&&order.offer.id==='recharge-custom-'+order.amount?{amount:(order.amount/100).toFixed(2)}:{offerId:order.offer.id}),paymentMethod:order.paymentMethod,orderId:order.id});setReviewOffer(order.offer);setActiveOrder(order);open('review');}
    catch(cause){setError(cause instanceof Error?cause.message:'无法保存订单核对信息');}
  }
  async function redeem(){
    if(mutation.current||!summary?.redeemConfigured||!cardCode.trim())return;mutation.current=true;setBusy(true);setError('');
    try{const result=await accountApi.redeem(cardCode.trim());await refreshCommerce();window.dispatchEvent(new Event('account:balance-changed'));if(mounted.current){setCardCode('');setNotice(result.duplicate?'该充值卡已兑换，余额与明细已刷新。':`已兑换 ${credits(result.credits)} 积分，余额与明细已刷新。`);close();}}
    catch(cause){if(mounted.current)setError(cause instanceof Error?cause.message:'兑换结果未确认，请刷新账户核对。');}
    finally{mutation.current=false;if(mounted.current)setBusy(false);}
  }
  function beginInvoice(){setSelectedOrderIds([]);setInvoiceTitleId(titles.find(record=>record.data.isDefault)?.id||titles[0]?.id||'');setActiveInvoice(null);open('invoice-request');}
  async function requestInvoice(){
    if(mutation.current||!summary?.invoiceConfigured||pendingInvoiceRef.current)return;
    const selected=orders.filter(order=>selectedOrderIds.includes(order.id)&&eligibleOrder(order));if(selected.length!==selectedOrderIds.length||!selected.length||!titles.some(record=>record.id===invoiceTitleId)){setError('请选择已支付且可开票的订单，以及有效的发票抬头。');return;}
    mutation.current=true;setBusy(true);setError('');let remembered=false;
    try{const intent:InvoiceIntent={idempotencyKey:crypto.randomUUID(),orderIds:selected.map(order=>order.id),invoiceTitleId,amount:selected.reduce((sum,order)=>sum+order.invoiceRemainingAmount,0)};rememberInvoice(intent);remembered=true;const value=await accountApi.createInvoice(intent);if(!mounted.current)return;applyInvoice(value);await refreshCommerce();}
    catch(cause){if(cause instanceof AccountApiError&&cause.data.invoice&&typeof cause.data.invoice==='object')applyInvoice(cause.data.invoice as AccountInvoice);else if(cause instanceof AccountApiError&&cause.status>=400&&cause.status<500&&cause.status!==409){rememberInvoice(null);remembered=false;}if(mounted.current)setError((cause instanceof Error?cause.message:'开票请求失败')+(remembered?' 已保留本次申请，只查询原申请，不会自动重复提交。':''));if(remembered)void checkInvoice(true).catch(()=>{});}
    finally{mutation.current=false;if(mounted.current)setBusy(false);}
  }
  const newTitle = () => {setEditingTitle(null);setInvoice(emptyInvoice());open('invoice-title');};
  const editTitle = (record:WorkspaceRecord) => {setEditingTitle(record);setInvoice({...emptyInvoice(),...record.data} as InvoiceDraft);open('invoice-title');};
  async function saveInvoice(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();setBusy(true);setError('');
    try {
      if(invoice.customerType==='company'&&!/^[A-Z0-9]{18}$/.test(invoice.taxId.trim()))throw new Error('企业纳税人识别号须为18位字母或数字');
      const data={...invoice,name:invoice.name.trim(),taxId:invoice.customerType==='company'?invoice.taxId.trim():'',email:invoice.email.trim(),storageMode:'local-profile'};
      const saved=editingTitle?await workspaceApi.save('invoice-title',editingTitle.id,{title:data.name,data}):await workspaceApi.create('invoice-title',{title:data.name,data});
      if(data.isDefault)for(const old of titles.filter(item=>item.id!==saved.id&&item.data.isDefault))await workspaceApi.save('invoice-title',old.id,{data:{...old.data,isDefault:false}});
      setTitles(await workspaceApi.records('invoice-title'));setInvoiceTab('titles');close();setNotice('发票抬头已保存到本地资料');
    } catch(cause) {setError(cause instanceof Error?cause.message:'保存抬头失败');}
    finally {setBusy(false);}
  }
  async function archiveTitle(record:WorkspaceRecord) {
    setBusy(true);setError('');try{await workspaceApi.archive('invoice-title',record.id);setTitles(list=>list.filter(item=>item.id!==record.id));setNotice('抬头已归档');}catch(cause){setError(cause instanceof Error?cause.message:'归档失败');}finally{setBusy(false);}
  }
  async function saveProfile(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();if(mutation.current)return;mutation.current=true;setBusy(true);setError('');
    try {
      const title=nicknameDraft.trim();if(!title)throw new Error('请输入昵称');
      const data={...profiles[0]?.data,storageMode:'local-profile'};
      const saved=profiles[0]?await workspaceApi.save('profile',profiles[0].id,{title,data}):await workspaceApi.create('profile',{title,data});
      if(!mounted.current)return;setProfiles([saved,...profiles.filter(item=>item.id!==saved.id)]);setNickname(saved.title);setEditingNickname(false);setNotice('昵称已保存。');window.dispatchEvent(new Event('account:profile-changed'));
    }catch(cause){if(mounted.current)setError(cause instanceof Error?cause.message:'保存昵称失败');}finally{mutation.current=false;if(mounted.current)setBusy(false);}
  }
  const shownNickname=nickname||verifiedProfile?.nickname||(verifiedProfile?.authenticated?'我的账户':'本地创作者');
  const beginBinding=(channel:ContactChannel)=>{setLinkChannel(channel);open('bind-contact');};
  const contactValue=(channel:ContactChannel)=>verifiedProfile?.contacts[channel]?.bound?<span>{channel==='phone'?verifiedProfile.contacts[channel]!.masked.replace(/^\+86(?=\d)/,'+86 '):verifiedProfile.contacts[channel]!.masked}</span>:profileLoading?<span className="ac-profile-muted">读取中…</span>:<button className="ac-profile-bind" onClick={()=>beginBinding(channel)}>立即绑定</button>;
  const profileForm=<div className="ac-profile-details"><dl>
    <div><dt>邮箱</dt><dd>{contactValue('email')}</dd></div><div><dt>手机号</dt><dd>{contactValue('phone')}</dd></div>
    <div><dt>昵称</dt><dd><button className="ac-nickname-edit" aria-label="编辑昵称" title="编辑昵称" disabled={busy} onClick={()=>{setNicknameDraft(shownNickname);setEditingNickname(value=>!value);setError('');setNotice('');}}>{shownNickname}<Pencil size={12}/></button></dd></div>
    <div><dt>注册时间</dt><dd>{verifiedProfile?.createdAt?new Date(verifiedProfile.createdAt).toLocaleDateString('zh-CN'):'—'}</dd></div>
  </dl>{editingNickname&&<form className="ac-nickname-form" onSubmit={event=>void saveProfile(event)}><label>昵称<input aria-label="编辑昵称内容" autoFocus required maxLength={100} value={nicknameDraft} disabled={busy} onChange={event=>setNicknameDraft(event.target.value)}/></label><div><button type="button" className="ac-button" disabled={busy} onClick={()=>setEditingNickname(false)}>取消</button><button className="ac-button dark" disabled={busy||!nicknameDraft.trim()}>{busy?'正在保存…':'保存昵称'}</button></div></form>}
    {profileError&&<p className="ac-error" role="alert">{profileError}</p>}{error&&<p className="ac-error" role="alert">{error}</p>}{notice&&<p className="ac-bind-notice" role="status">{notice}</p>}
  </div>;
  const filteredTasks=tasks.filter(task=>(usageStatus==='all'||task.status===usageStatus)&&(usageTool==='all'||task.tool===usageTool));
  const reservationById=new Map((reservations||[]).map(item=>[item.id,item]));
  const ledgerReservationStatus=(item:AccountLedger)=>reservationById.get(item.reservationId||'')?.status||item.status;
  const currentReservations=(reservations||[]).filter(item=>item.status==='reserved'||item.status==='review');
  const filteredLedger=ledger.filter(item=>(ledgerType==='全部'||ledgerLabels[item.type]===ledgerType)&&(ledgerTool==='全部工具'||taskTools[item.tool||'']===ledgerTool));
  const eligibleOrders=orders.filter(eligibleOrder),invoiceAmount=eligibleOrders.filter(order=>selectedOrderIds.includes(order.id)).reduce((sum,order)=>sum+order.invoiceRemainingAmount,0);
  const feedback=<>{error&&<p className="ac-error" role="alert">{error}</p>}{notice&&<p className="ac-notice" role="status">{notice}</p>}</>;
  const creditRate=[summary?.creditsPerCny,offers.creditsPerCny].find(value=>typeof value==='number'&&Number.isFinite(value)&&value>0);
  const creditRuleView=creditRate===undefined?null:<p className="ac-note ac-credit-rule">当前新订单与报价：1 元 = {creditRate.toLocaleString('zh-CN',{maximumFractionDigits:6,useGrouping:false})} 积分。历史订单与任务按原记录，不按当前比例重算。</p>;
  const sourceTotalsView=<section className="ac-source-accounting" aria-label="积分来源记账">
    <p className="ac-note">Web 与小程序共用同一余额，以下仅按来源记账；历史未标记的记录归入历史 / 未知。扣款包含任务预占与待核对积分，最终结算以任务记录为准；积分退回不是现金退款。</p>
    {summary?.sourceTotals?<details><summary>按来源查看积分汇总</summary><div className="ac-table-scroll"><table className="ac-usage-table ac-source-table" aria-label="按来源统计积分"><thead><tr><th scope="col">来源</th><th scope="col">充值积分</th><th scope="col">兑换积分</th><th scope="col">累计扣款积分</th><th scope="col">积分退回</th><th scope="col">净扣款积分</th></tr></thead><tbody>{clientSources.map(source=>{const totals=summary.sourceTotals?.[source];return <tr key={source}><th scope="row">{clientSourceLabel(source)}</th><td>{credits(totals?.rechargedCredits)}</td><td>{credits(totals?.redeemedCredits)}</td><td>{credits(totals?.consumedCredits)}</td><td>{credits(totals?.refundedCredits)}</td><td>{credits(totals?.netConsumedCredits)}</td></tr>;})}</tbody></table></div></details>:<p className="ac-note" role="status">{loading&&!summary?'正在读取来源统计…':'来源统计暂未提供。'}</p>}
  </section>;
  const ledgerView=loading&&!summary?<div className="ac-empty ac-ledger-empty">正在读取积分明细…</div>:filteredLedger.length?<div className="ac-table-scroll"><table className="ac-usage-table ac-ledger-table"><thead><tr><th>时间</th><th>类型</th><th>明细</th><th>积分变动</th><th>有效期</th></tr></thead><tbody>{filteredLedger.map(item=><tr key={item.id}><td>{displayDate(item.createdAt)}</td><td>{ledgerLabels[item.type]||item.type}</td><td>{item.description}<small className="ac-client-source">来源：{clientSourceLabel(item.clientSource)}</small>{ledgerReservationStatus(item)&&<small className={'ac-reservation-status '+ledgerReservationStatus(item)}>{reservationLabels[ledgerReservationStatus(item)!]}</small>}</td><td className={item.delta>=0?'ac-credit-in':'ac-credit-out'}>{item.delta>0?'+':''}{credits(item.delta)}</td><td>{item.expiresAt?displayDate(item.expiresAt):'—'}</td></tr>)}</tbody></table></div>:<div className="ac-empty ac-ledger-empty">{summary?'没有匹配的明细':'暂时无法读取积分明细'}</div>;
  const invoicesView=invoiceRecords.length?<div className="ac-table-scroll"><table className="ac-usage-table ac-invoice-table"><thead><tr><th>申请时间</th><th>发票抬头</th><th>金额</th><th>状态</th><th>发票</th></tr></thead><tbody>{invoiceRecords.map(value=><tr key={value.id}><td>{displayDate(value.createdAt)}</td><td>{value.title.name}</td><td>¥ {cents(value.amount)}</td><td><span>{invoiceLabels[value.status]}</span>{value.error&&<small className="ac-business-error">{value.error}</small>}</td><td>{value.invoiceNumber&&<span>{value.invoiceNumber}</span>}{checkoutUrl(value.downloadUrl)&&<a className="ac-text-button" href={checkoutUrl(value.downloadUrl)} target="_blank" rel="noopener noreferrer">下载发票</a>}</td></tr>)}</tbody></table></div>:<div className="ac-empty ac-invoice-empty">{loading?'正在读取开票记录…':'暂无开票记录'}</div>;
  const reservationsView=<div className="ac-credit-reservations"><div className="ac-billing-caption"><span>{summary?.billingEnabled===undefined?'正在读取积分计费状态…':summary.billingEnabled?'积分任务计费已启用':'积分任务计费未启用'}</span>{summary?.billingEnabled&&<small>当前可用积分已扣除预占，预占 {credits(summary.reservedCredits)} · 其中待核对 {credits(summary.reviewCredits)}</small>}<button className="ac-text-button" disabled={busy} onClick={()=>void refreshCommerce().catch(cause=>setReservationError((cause as Error).message))}><RefreshCw size={12}/>刷新</button></div>{reservationError?<p className="ac-note" role="status">预占记录暂不可用：{reservationError}</p>:currentReservations.length>0?<details open><summary>当前任务预占 · {currentReservations.length}</summary><div className="ac-table-scroll"><table className="ac-usage-table ac-reservation-table"><thead><tr><th>任务</th><th>状态</th><th>预估积分</th><th>预占积分</th><th>更新时间</th></tr></thead><tbody>{currentReservations.map(item=><tr key={item.id}><td>{tasks.find(task=>task.id===item.taskId)?.prompt?.slice(0,36)||item.taskId}<small className="ac-reservation-task">{item.taskId}</small><small className="ac-client-source">来源：{clientSourceLabel(item.clientSource)}</small></td><td><span className={'ac-reservation-status '+item.status}>{reservationLabels[item.status]}</span>{item.reason&&<small className="ac-business-error">{reservationReasons[item.reason]||item.reason}</small>}</td><td>{credits(item.quotedCredits)}</td><td>{credits(item.reservedCredits)}</td><td>{displayDate(item.updatedAt)}</td></tr>)}</tbody></table></div><p className="ac-note">预占与最终结算由服务端核对；未知上游结果会保留待核对状态。</p></details>:summary?.billingEnabled&&<p className="ac-note">当前没有待处理的积分预占。</p>}</div>;
  const paymentView=activeOrder?<div className="ac-checkout"><p className={'ac-order-status '+activeOrder.status}>{orderLabels[activeOrder.status]}<small>订单 {activeOrder.id} · 来源：{clientSourceLabel(activeOrder.clientSource)}</small></p>{activeOrder.error&&<p className="ac-error">{activeOrder.error}</p>}{!terminalOrder(activeOrder)&&<PaymentCheckout key={activeOrder.id} order={activeOrder}/>}{activeOrder.status==='paid'&&<p className="ac-notice">服务端已确认支付，余额以账户数据为准。</p>}</div>:pendingOrder?<div className="ac-unconfigured"><RefreshCw size={18}/><div><strong>支付请求正在核对</strong><p>本次请求已保存。请继续查询原订单，避免重复购买。</p><button className="ac-text-button" disabled={busy} onClick={()=>void checkOrder().catch(cause=>setError((cause as Error).message))}>查询原订单</button>{!pendingOrder.orderId&&<button className="ac-text-button" disabled={busy||!paymentReady} onClick={()=>void restorePendingOrder()}>恢复原充值请求</button>}<p>恢复时仅使用已保存的原金额和支付方式，不会自动重复下单。</p></div></div>:null;
  return <section className={'account-workspace'+(overlayOnly?' ac-overlay-only':'')}>
    {!overlayOnly&&<>
    {isInvoices?<><div className="ac-page-heading"><div><button className="ac-back" onClick={()=>navigate('/account')}><ArrowLeft size={16}/>返回我的积分</button><h1>发票管理</h1></div><div className="ac-heading-actions"><button className="ac-button" onClick={newTitle}>新增抬头</button><button className="ac-button dark" disabled={!summary?.invoiceConfigured||(!eligibleOrders.length&&!pendingInvoice)} title={!summary?.invoiceConfigured?'开票服务尚未配置':!eligibleOrders.length?'暂无已支付且可开票订单':undefined} onClick={beginInvoice}>申请开票</button></div></div><div className="ac-invoice-summary"><span>可开票金额</span><strong>¥ {cents(summary?.invoice.eligibleAmount)}</strong><div><label>开票中金额<b>¥ {cents(summary?.invoice.processingAmount)}</b></label><label>已开票金额<b>¥ {cents(summary?.invoice.issuedAmount)}</b></label></div></div><div className="ac-tabs"><button className={invoiceTab==='records'?'selected':''} onClick={()=>setInvoiceTab('records')}>开票记录</button><button className={invoiceTab==='titles'?'selected':''} onClick={()=>setInvoiceTab('titles')}>抬头管理</button></div>{invoiceTab==='records'?invoicesView:<div className="ac-invoice-titles">{titles.length?titles.map(record=><article key={record.id}><FileText size={24}/><div><strong>{record.title}{record.data.isDefault&&<small>默认</small>}</strong><p>{record.data.customerType==='personal'?'个人':'企业'} · {record.data.invoiceType==='special'?'增值税专用发票':'电子普通发票'}</p><span>{record.data.email}</span></div><button className="ac-button" disabled={busy} onClick={()=>editTitle(record)}>编辑</button><button className="ac-icon-button" disabled={busy} aria-label={`归档${record.title}`} onClick={()=>void archiveTitle(record)}><Trash2 size={16}/></button></article>):<div className="ac-empty ac-invoice-empty"><span>暂无发票抬头</span><button className="ac-text-button" onClick={newTitle}><Plus size={15}/>新增抬头</button></div>}</div>}<p className="ac-note">{summary?.invoiceConfigured?'仅已支付且有可开票余额的订单可申请，处理结果由开票服务返回。':'开票服务尚未配置，可先保存和管理发票抬头。'}</p>{pendingInvoice&&<button className="ac-button" disabled={busy} onClick={()=>void checkInvoice().catch(cause=>setError((cause as Error).message))}><RefreshCw size={14}/>查询原开票申请</button>}</>:isProfile?<><div className="ac-page-heading"><div><button className="ac-back" onClick={()=>navigate('/account')}><ArrowLeft size={16}/>返回我的积分</button><h1>个人信息</h1></div></div><div className="ac-profile-card"><UserRound size={24}/>{profileForm}</div></>:<>
      <div className="ac-page-heading"><h1>我的积分</h1><button className="ac-text-button ac-profile-link" onClick={()=>open('profile')}><UserRound size={15}/>个人信息</button></div>
      <div className="ac-credit-summary"><div className="ac-total-credit"><span>可用积分</span><div><strong>{credits(summary?.balance)}</strong><small>{summary&&summary.subscriptionCredits>0?<> = 历史订阅积分 {credits(summary.subscriptionCredits)} + 充值积分 {credits(summary.rechargeCredits)}</>:'充值余额按实际用量扣除'}</small></div></div>{summary&&summary.subscriptionCredits>0&&<div className="ac-credit-part"><span>历史订阅积分</span><strong>{credits(summary.subscriptionCredits)}</strong><small>-</small></div>}<div className="ac-credit-part"><span>充值积分</span><strong>{credits(summary?.rechargeCredits)}</strong><small>-</small></div><div className="ac-credit-actions"><button className="ac-button" onClick={()=>open('redeem')}>兑换充值卡</button><button className="ac-button dark" onClick={()=>open('recharge')}>充值</button></div></div>
      {creditRuleView}
      {sourceTotalsView}
      {reservationsView}
      <div className="ac-section-heading"><h2>积分明细</h2><button className="ac-button dark" onClick={()=>navigate('/account/invoices')}>发票管理</button></div>
      <div className="ac-ledger-filters"><div><span>类型</span>{ledgerTypes.map(type=><button key={type} className={ledgerType===type?'selected':''} onClick={()=>setLedgerType(type)}>{type}</button>)}</div><div><span>工具</span>{ledgerTools.map(tool=><button key={tool} className={ledgerTool===tool?'selected':''} onClick={()=>setLedgerTool(tool)}>{tool}</button>)}</div></div>
      {ledgerView}<p className="ac-note">{summary?(paymentReady?'积分以实际到账和账户流水为准。':'支付渠道尚未配置，可查看充值规则和已有账户流水。'):'账户业务数据暂不可用，请刷新后重试。'} 积分退回仅恢复账户积分，不是现金退款。模型实际费用以服务商账单为准。</p>{(orders.length>0||pendingOrder)&&<details className="ac-purchase-history"><summary>充值与历史订单{orders.length>0?' · '+orders.length:''}</summary>{pendingOrder&&<button className="ac-button" disabled={busy} onClick={resumePendingOrder}><RefreshCw size={14}/>继续上次支付</button>}{orders.map(order=><article key={order.id}><div><strong>{order.offer.name}</strong><small>{displayDate(order.createdAt)} · {order.id}</small><small className="ac-client-source">来源：{clientSourceLabel(order.clientSource)}</small></div><span>¥ {cents(order.amount)}</span><span>{credits(order.offer.credits)} 积分</span><span>{orderLabels[order.status]}</span>{!terminalOrder(order)&&<button className="ac-text-button" onClick={()=>continueOrder(order)}>继续查看</button>}</article>)}</details>}
      <div className="ac-usage-heading"><div><h2>模型用量记录</h2><p>记录本地实际创作任务与产物数量，不代表消费金额或积分扣费。</p></div><button className="ac-button" disabled={loading} onClick={()=>void refresh()}><RefreshCw size={14}/>刷新</button></div>
      <div className="ac-usage-stats"><span>任务总数<b>{tasks.length}</b></span><span>已完成<b>{tasks.filter(task=>task.status==='succeeded').length}</b></span><span>产物数量<b>{tasks.reduce((total,task)=>total+(task.outputs?.length||0),0)}</b></span><span>执行中<b>{tasks.filter(task=>['queued','running'].includes(task.status)).length}</b></span></div>
      <div className="ac-usage-filters"><select aria-label="任务状态" value={usageStatus} onChange={event=>setUsageStatus(event.target.value)}><option value="all">全部状态</option>{Object.entries(taskStatuses).map(([status,label])=><option key={status} value={status}>{label}</option>)}</select><select aria-label="任务工具" value={usageTool} onChange={event=>setUsageTool(event.target.value)}><option value="all">全部工具</option>{Object.entries(taskTools).map(([tool,label])=><option key={tool} value={tool}>{label}</option>)}</select></div>
      {loading?<div className="ac-empty">正在读取任务记录…</div>:filteredTasks.length?<div className="ac-table-scroll"><table className="ac-usage-table"><thead><tr><th>时间</th><th>工具</th><th>任务内容</th><th>执行方式</th><th>状态</th><th>产物</th></tr></thead><tbody>{filteredTasks.map(task=><tr key={task.id}><td>{displayDate(task.createdAt)}</td><td>{taskTools[task.tool]||task.tool}</td><td title={task.prompt}>{task.prompt||task.stage}</td><td>{task.mode==='live'?'模型接口':task.mode==='local'?'本地处理':'来源未确认'}</td><td><span className={'ac-status '+task.status}>{taskStatuses[task.status]||task.status}</span></td><td>{task.outputs?.length||0}</td></tr>)}</tbody></table></div>:<div className="ac-empty">暂无匹配的任务记录</div>}
    </>}
    {!modal&&error&&<p className="ac-error" role="alert">{error}</p>}{notice&&<p className="ac-notice" role="status">{notice}</p>}
    </>}
    {modal==='recharge'&&<Dialog title="充值" className="ac-recharge-modal ac-paygo-modal" onClose={close}>
      <RechargeAmountForm value={amountInput} policy={offers.rechargePolicy} disabled={busy} paymentReady={paymentReady} pending={pendingOrder} loading={loading} onChange={value=>{setAmountInput(value);setAccepted(false);}} onReview={beginReview} onResume={resumePendingOrder}/>
      <button className="ac-text-button" onClick={()=>open('redeem')}>兑换充值卡</button>{feedback}
    </Dialog>}
    {modal==='review'&&(reviewOffer||pendingOrder)&&<Dialog title={activeOrder||pendingOrder?'支付订单':'确认充值'} className="ac-review-modal" onClose={close} footer={<><button className="ac-button" disabled={busy} onClick={()=>open('recharge')}><ChevronLeft size={15}/>返回充值</button>{activeOrder&&terminalOrder(activeOrder)?<button className="ac-button dark" onClick={close}>完成</button>:pendingOrder?<button className="ac-button cyan" disabled={busy} onClick={()=>void checkOrder().catch(cause=>setError((cause as Error).message))}>刷新支付状态</button>:<button className="ac-button cyan" disabled={busy||!accepted||!paymentReady} title={!paymentReady?'支付渠道尚未配置':!accepted?'请先核对充值金额和到账信息':undefined} onClick={()=>void pay()}>{busy?'正在创建订单…':'确认支付 ¥'+cents(reviewOffer?.amount)}</button>}</>}>
      {reviewOffer?<RechargeOrderDetails offer={reviewOffer} order={activeOrder} sourceLabel={clientSourceLabel(activeOrder?.clientSource)}/>:<p className="ac-note">{pendingOrder?.amount?'原充值请求金额为 ¥'+pendingOrder.amount+'。 ':''}正在核对原订单，不会按当前金额重新下单。</p>}
      {!activeOrder&&!pendingOrder&&<><h3 className="ac-field-title">支付方式</h3><div className="ac-payment-options">{offers.paymentMethods.map(value=><label key={value}><input type="radio" name="payment-style" checked={paymentStyle===value} onChange={()=>setPaymentStyle(value)}/><CreditCard size={18}/>{paymentNames[value]||value}</label>)}</div><label className="ac-agreement"><input type="checkbox" checked={accepted} onChange={event=>setAccepted(event.target.checked)}/>我已核对充值金额、到账积分及有效期</label></>}
      {!paymentReady&&!activeOrder&&!pendingOrder&&<div className="ac-unconfigured"><CreditCard size={18}/><div><strong>支付渠道尚未配置</strong><p>当前可查看充值规则，暂不能发起付款或增加积分余额。</p></div></div>}{paymentView}{feedback}
    </Dialog>}
    {modal==='redeem'&&<Dialog title="兑换充值卡" className="ac-redeem-modal" onClose={close} footer={<><button className="ac-button" disabled={busy} onClick={close}>取消</button><button className="ac-button dark" disabled={busy||!summary?.redeemConfigured||!cardCode.trim()} onClick={()=>void redeem()}>{busy?'正在兑换…':'确认兑换'}</button></>}><label className="ac-stacked-field">充值卡卡密<input aria-label="充值卡卡密" placeholder="GC-XXXX-XXXX-XXXX-XXXX" maxLength={100} autoComplete="off" value={cardCode} disabled={busy} onChange={event=>setCardCode(event.target.value.toUpperCase())}/></label><p className="ac-note">{summary?.redeemConfigured?'成功兑换后会从账户服务重新读取余额与流水。':'充值卡兑换服务尚未配置，暂不能提交兑换。'}</p>{feedback}</Dialog>}
    {modal==='invoice-request'&&<Dialog title="申请开票" className="ac-invoice-request-modal" onClose={close} footer={<><button className="ac-button" disabled={busy} onClick={close}>关闭</button>{pendingInvoice?<button className="ac-button dark" disabled={busy} onClick={()=>void checkInvoice().catch(cause=>setError((cause as Error).message))}>查询原申请</button>:activeInvoice&&terminalInvoice(activeInvoice)?<button className="ac-button dark" onClick={close}>完成</button>:<button className="ac-button dark" disabled={busy||!summary?.invoiceConfigured||!invoiceTitleId||!selectedOrderIds.length||!invoiceAmount} onClick={()=>void requestInvoice()}>{busy?'正在提交…':'确认申请 ¥'+cents(invoiceAmount)}</button>}</>}>
      {activeInvoice?<div className="ac-checkout"><h3>{invoiceLabels[activeInvoice.status]}</h3><p className="ac-note">申请 {activeInvoice.id} · ¥ {cents(activeInvoice.amount)}</p>{activeInvoice.error&&<p className="ac-error">{activeInvoice.error}</p>}{checkoutUrl(activeInvoice.downloadUrl)&&<a className="ac-button" href={checkoutUrl(activeInvoice.downloadUrl)} target="_blank" rel="noopener noreferrer">下载发票</a>}</div>:pendingInvoice?<p className="ac-note">申请结果正在核对。已保留原申请信息，不会重复提交。</p>:<><label className="ac-stacked-field">发票抬头<select aria-label="选择开票抬头" value={invoiceTitleId} onChange={event=>setInvoiceTitleId(event.target.value)}><option value="">请选择抬头</option>{titles.map(record=><option key={record.id} value={record.id}>{record.title}{record.data.isDefault?'（默认）':''}</option>)}</select></label>{!titles.length&&<p className="ac-note">请先关闭此窗口，在抬头管理中保存发票抬头。</p>}<h3 className="ac-field-title">选择已支付的可开票订单</h3><div className="ac-invoice-orders">{eligibleOrders.map(order=><label key={order.id}><input type="checkbox" checked={selectedOrderIds.includes(order.id)} onChange={event=>setSelectedOrderIds(ids=>event.target.checked?[...ids,order.id]:ids.filter(id=>id!==order.id))}/><span><strong>{order.offer.name}</strong><small>{displayDate(order.paidAt||order.createdAt)} · {order.id}</small></span><b>¥ {cents(order.invoiceRemainingAmount)}</b></label>)}</div>{!eligibleOrders.length&&<div className="ac-empty">暂无已支付且可开票的订单</div>}</>}{!summary?.invoiceConfigured&&<p className="ac-note">开票服务尚未配置，暂不能提交申请。</p>}{feedback}
    </Dialog>}
    {modal==='invoice-title'&&<Dialog title={editingTitle?'编辑抬头':'新增抬头'} className="ac-invoice-modal" onClose={close}><form onSubmit={event=>void saveInvoice(event)}><div className="ac-invoice-fields"><div className="ac-form-row"><label>抬头类型 <i>*</i></label><div className="ac-radio-row">{[['personal','个人'],['company','企业']].map(([value,label])=><label key={value}><input type="radio" name="invoice-customer" checked={invoice.customerType===value} onChange={()=>setInvoice(data=>({...data,customerType:value as InvoiceDraft['customerType'],invoiceType:value==='personal'?'normal':data.invoiceType}))}/>{label}</label>)}</div></div><div className="ac-form-row"><label>发票类型 <i>*</i></label><div className="ac-radio-row"><label><input type="radio" name="invoice-type" checked={invoice.invoiceType==='normal'} onChange={()=>setInvoice(data=>({...data,invoiceType:'normal'}))}/>电子普通发票</label><label><input type="radio" name="invoice-type" disabled={invoice.customerType==='personal'} checked={invoice.invoiceType==='special'} onChange={()=>setInvoice(data=>({...data,invoiceType:'special'}))}/>增值税专用发票</label></div></div><label className="ac-form-row"><span>{invoice.customerType==='company'?'企业名称':'个人姓名'} <i>*</i></span><input required aria-label={invoice.customerType==='company'?'企业名称':'个人姓名'} value={invoice.name} maxLength={200} placeholder={invoice.customerType==='company'?'请输入企业名称':'请输入个人姓名'} onChange={event=>setInvoice(data=>({...data,name:event.target.value}))}/></label>{invoice.customerType==='company'&&<label className="ac-form-row"><span>纳税人识别号 <i>*</i></span><input required aria-label="纳税人识别号" pattern="[A-Z0-9]{18}" maxLength={18} value={invoice.taxId} placeholder="请输入 18 位单位税号" onChange={event=>setInvoice(data=>({...data,taxId:event.target.value.toUpperCase()}))}/></label>}<label className="ac-form-row"><span>邮箱地址 <i>*</i></span><input required type="email" aria-label="发票邮箱地址" value={invoice.email} maxLength={200} placeholder="请输入接收发票的邮箱" onChange={event=>setInvoice(data=>({...data,email:event.target.value}))}/></label>{([['bank','开户银行'],['bankAccount','银行账号'],['address','注册地址'],['phone','联系电话']] as const).map(([field,label])=><label className="ac-form-row" key={field}><span>{label}</span><input aria-label={label} value={invoice[field]} maxLength={field==='address'?300:120} placeholder="选填" onChange={event=>setInvoice(data=>({...data,[field]:event.target.value}))}/></label>)}<label className="ac-form-row"><span>默认抬头</span><span><input type="checkbox" className="ac-switch" aria-label="默认抬头" checked={invoice.isDefault} onChange={event=>setInvoice(data=>({...data,isDefault:event.target.checked}))}/></span></label><p className="ac-note">抬头将保存到本地资料；保存不会提交开票申请。</p>{error&&<p className="ac-error" role="alert">{error}</p>}</div><div className="ac-invoice-form-footer"><button type="button" className="ac-button" onClick={close}>取消</button><button className="ac-button dark" disabled={busy}>{busy?'保存中…':'确定'}</button></div></form></Dialog>}
    {modal==='profile'&&<Dialog title="个人信息" className="ac-profile-modal" onClose={()=>{if(!busy)close();}}>{profileForm}</Dialog>}
    {modal==='bind-contact'&&<BindContactDialog key={linkChannel} channel={linkChannel} profile={verifiedProfile} onClose={()=>open('profile')} onBound={value=>{profileRevision.current++;setVerifiedProfile(value);setProfileError('');setModal('profile');setNotice(`${linkChannel==='email'?'邮箱':'手机号'}绑定成功，可使用验证码登录当前账号。`);window.dispatchEvent(new Event('account:auth-changed'));}}/>}
    {modal==='contact'&&<Dialog title="联系客服" className="ac-contact-modal" onClose={close}><div className="ac-unconfigured"><FileText size={18}/><div><strong>客服渠道尚未配置</strong><p>请联系当前服务的运营方。</p></div></div></Dialog>}
  </section>;
}
