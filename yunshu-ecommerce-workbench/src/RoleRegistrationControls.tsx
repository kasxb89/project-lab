import { useEffect, useRef, useState } from 'react';
import { LoaderCircle, RefreshCw } from 'lucide-react';
import { validCreativeQuote, type CreativeQuote } from './account-api';
import CreativeQuoteDetails from './CreativeQuoteDetails';
import { roleRegistrationApi, type RoleRegistrationConfig, type RoleRegistrationView } from './role-registration-api';
import { RoleRegistrationState, type RegistrationTicket } from './role-registration-state';
import { workspaceApi, type WorkspaceRecord } from './workspace-api';
import { workspaceStorageKey } from './workspace-client.mjs';

const labels:Record<RoleRegistrationView['status'],string>={registering:'正在提交角色',processing:'角色创建中',ready:'角色创建完成',failed:'角色创建失败',submission_unknown:'提交结果待核对'};
type Review = {role:WorkspaceRecord;quote:CreativeQuote;requestId:string};
export default function RoleRegistrationControls({role,disabled,onSave,onChange,onBusyChange}:{role:WorkspaceRecord|null;disabled:boolean;onSave:()=>Promise<WorkspaceRecord>;onChange:(role:WorkspaceRecord)=>void;onBusyChange:(busy:boolean)=>void}) {
  const [config,setConfig]=useState<RoleRegistrationConfig|null>(null),[job,setJob]=useState<RoleRegistrationView|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[review,setReview]=useState<Review|null>(null),[uncertain,setUncertain]=useState(false);
  const hosted=config?.mode==='hosted-reference'||job?.mode==='hosted-reference';
  const alive=useRef(true),locked=useRef(false);
  const state=useRef<RoleRegistrationState|null>(null);
  if (!state.current) state.current=new RoleRegistrationState({getItem:key=>localStorage.getItem(key),setItem:(key,value)=>localStorage.setItem(key,value),removeItem:key=>localStorage.removeItem(key)},id=>workspaceStorageKey('role.registration.intent.'+id));
  const machine=state.current;
  const callbacks=useRef({onChange,onBusyChange,onSave});callbacks.current={onChange,onBusyChange,onSave};
  const publish=()=>{if(alive.current){setJob(machine.job);setUncertain(Boolean(machine.intent));}};
  const syncRole=async(ticket:RegistrationTicket)=>{const record=await workspaceApi.record('role',ticket.roleId);if(alive.current&&machine.valid(ticket))callbacks.current.onChange(record);};
  const refresh=async()=>{
    if(!machine.roleId)return;
    const ticket=machine.beginRead(),intent=machine.intent;
    let next=await roleRegistrationApi.current(ticket.roleId);
    // The role's latest record is not proof about a different, lost response.
    if(intent&&next?.clientRequestId!==intent.requestId){const rows=await roleRegistrationApi.list();next=rows.find(value=>value.roleId===intent.roleId&&value.clientRequestId===intent.requestId)||null;}
    if(alive.current&&machine.acceptRead(ticket,next)){publish();if(next&&['ready','failed'].includes(next.status))await syncRole(machine.ticket());}
    return next;
  };
  useEffect(()=>{alive.current=true;void roleRegistrationApi.config().then(value=>{if(alive.current)setConfig(value);}).catch(reason=>{if(alive.current)setError(reason.message);});return()=>{alive.current=false;callbacks.current.onBusyChange(false);};},[]);
  useEffect(()=>{callbacks.current.onBusyChange(busy);},[busy]);
  useEffect(()=>{
    try{const changed=machine.select(role?.id||'');if(changed){setReview(null);setError('');publish();}if(role?.id&&(changed||!locked.current)){const id=role.id;void refresh().catch(reason=>{if(alive.current&&machine.roleId===id)setError(reason.message);});}}
    catch(reason){setError(reason instanceof Error?reason.message:'无法读取角色提交记录');}
  },[role?.id]);
  useEffect(()=>{if(!job?.waiting||!['registering','processing'].includes(job.status))return;const timer=setTimeout(()=>{void refresh().catch(reason=>{if(alive.current)setError(reason.message);});},2000);return()=>clearTimeout(timer);},[job]);
  const perform=async(action:()=>Promise<void>)=>{
    if(locked.current)return;locked.current=true;setBusy(true);setError('');
    try{await action();}catch(reason){if(alive.current)setError(reason instanceof Error?reason.message:'角色操作未完成');}
    finally{locked.current=false;if(alive.current)setBusy(false);}
  };
  const submit=async(value:Review,resave=false)=>{
    if(machine.roleId!==value.role.id)throw new Error('当前角色已改变，请重新确认创建');
    if(!validCreativeQuote(value.quote)||value.quote.chargeable&&!value.quote.sufficientBalance)throw new Error('可用积分不足或报价无效，请重新核对');
    const scope=machine.ticket();
    if(resave){const saved=await callbacks.current.onSave();if(!machine.valid(scope)||saved.id!==value.role.id)throw new Error('当前角色已改变，请重新确认创建');}
    let ticket:RegistrationTicket;
    try{ticket=machine.beginSubmission(value.requestId);publish();}catch(reason){publish();throw reason;}
    if(alive.current)setReview(null);
    try{
      const result=await roleRegistrationApi.create(value.role.id,value.requestId,value.quote.fingerprint);
      if(alive.current&&machine.acceptSubmission(ticket,result)){publish();await syncRole(machine.ticket());}
    }catch(reason){
      if(alive.current&&machine.rejectSubmission(ticket,reason)){publish();if(machine.intent)await refresh().catch(()=>{});}
      throw reason;
    }
  };
  const begin=()=>void perform(async()=>{
    if(!config?.configured)throw new Error('角色服务尚未配置');
    const startingRole=machine.roleId,record=await callbacks.current.onSave();
    if(!alive.current||machine.roleId!==startingRole&&machine.roleId!==record.id)return;
    machine.select(record.id);publish();
    if(machine.intent){await refresh();if(machine.intent)throw new Error('原角色提交结果仍待核对，请继续查询原提交');if(machine.job&&machine.job.status!=='failed')return;}
    const ticket=machine.beginRead(),previous=await roleRegistrationApi.current(record.id);
    if(!alive.current||!machine.acceptRead(ticket,previous))return;publish();
    if(previous&&previous.status!=='failed'){await syncRole(machine.ticket());return;}
    const scope=machine.ticket(),quote=await roleRegistrationApi.quote(record.id);
    if(!alive.current||!machine.valid(scope))return;
    if(!validCreativeQuote(quote))throw new Error('无法确认角色创建费用，请稍后重试');
    const value={role:record,quote,requestId:crypto.randomUUID()};
    // Merely showing a fee confirmation does not create a pending submission.
    if(quote.chargeable){setReview(value);return;}
    await submit(value);
  });
  const action=(kind:'cancel'|'resume')=>void perform(async()=>{const ticket=machine.ticket();if(!ticket.roleId)return;const result=await roleRegistrationApi[kind](ticket.roleId);if(alive.current&&machine.acceptAction(ticket,result)){publish();await syncRole(machine.ticket());}});
  const rebind=()=>void perform(async()=>{const ticket=machine.ticket();if(!ticket.roleId)return;const result=await roleRegistrationApi.rebind(ticket.roleId);if(alive.current&&machine.acceptAction(ticket,result)){publish();await syncRole(machine.ticket());}});
  const canCreate=!job||job.status==='failed';
  return <div className="aw-registration-controls">
    {(job||uncertain)&&<div className={'aw-registration-status '+(uncertain?'submission_unknown':job?.status)} role="status"><strong>{uncertain?'正在核对原提交':job?hosted?({registering:'正在保存云端参考素材',processing:'正在校验参考素材',ready:'云端参考素材已就绪',failed:'参考素材保存失败',submission_unknown:'保存结果待核对'}[job.status]):labels[job.status]:''}</strong>{job?.status==='processing'&&!job.waiting&&<span>已停止本地等待，上游可能仍在处理。</span>}{(uncertain||job?.status==='submission_unknown')&&<span>{hosted?'请核对原保存记录，避免重复创建参考库。':'请核对原提交，避免再次创建和扣费。'}关闭后再次打开仍可继续核对。</span>}{job?.status==='ready'&&<span>{job.generationBinding==='hosted-reference'?`已保存${job.imageCount?` ${job.imageCount} 张`:''}角色参考图，HappyWan 生成将读取并校验这些图片。此操作不训练模型，保存与重新绑定免费。`:job.generationBinding==='native-reference'?`原生角色引用已就绪，适用于 ${(job.supportedProtocols||[]).join('、')}；其他模型使用角色图片。`:'当前生成使用角色图片引用；服务未提供可用于原生生成的角色引用。'}</span>}{job?.error&&<span>{job.error}</span>}<div><button type="button" disabled={busy} onClick={()=>void perform(async()=>{await refresh();})}><RefreshCw size={12}/>核对状态</button>{job?.waiting&&['registering','processing'].includes(job.status)&&<button type="button" disabled={busy} onClick={()=>action('cancel')}>{hosted?'取消保存':'停止等待'}</button>}{job?.canResume&&!job.waiting&&<button type="button" disabled={busy} onClick={()=>action('resume')}>继续查询</button>}{hosted&&job?.status==='ready'&&<button type="button" disabled={busy||uncertain} onClick={rebind}>免费重新绑定当前模型</button>}</div></div>}
    {error&&<p className="aw-error" role="alert">{error}</p>}
    {review?<div className="aw-registration-review" role="group" aria-label="确认角色创建费用"><CreativeQuoteDetails quote={review.quote}/>{review.quote.chargeable&&!review.quote.sufficientBalance&&<p className="aw-error" role="alert">可用积分不足，请先查看账户余额。</p>}<button className="aw-button" type="button" disabled={busy} onClick={()=>setReview(null)}>返回</button><button className="aw-button dark" type="button" disabled={busy||disabled||review.quote.chargeable&&!review.quote.sufficientBalance} onClick={()=>void perform(()=>submit(review,true))}>确认创建角色</button></div>:canCreate&&!uncertain?<button className="aw-button dark aw-registration-create" type="button" disabled={busy||disabled||!config?.configured} title={!config?.configured?'角色服务尚未配置，配置后可创建云端角色':undefined} onClick={begin}>{busy?<><LoaderCircle size={13} className="spin"/>{hosted?'正在保存…':'正在提交…'}</>:<><span>{hosted?job?.status==='failed'?'重新保存云端参考':'保存云端角色参考':job?.status==='failed'?'重新创建角色':'创建角色'}</span>{!config?.configured?<small>服务未配置，费用待报价</small>:<small>{hosted?'免费保存参考图，生成费用另行报价':'按确认报价创建'}</small>}</>}</button>:null}
    {!config?.configured&&!error&&<span className="aw-registration-unavailable">角色服务尚未配置</span>}
  </div>;
}
