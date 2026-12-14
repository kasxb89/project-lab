import type { ModelDescriptor } from '../shared/types';
import type { CreativeTask } from './workspace-api';

export interface NativeVideoOptions {
  durationMode?:'fixed'|'auto';taskType?:'reference'|'auto'|'edit'|'extend';draft?:boolean;draftSourceTaskId?:string;
  outputFormat?:'mp4'|'mov';promptExtend?:boolean;seed?:number;returnLastFrame?:boolean;watermark?:boolean;
  webSearch?:boolean;priority?:number;executionExpiresAfter?:number;
}
export interface NativeVideoSettingsValue {native?:NativeVideoOptions;ratio:string;resolution:string;duration:number;audio:boolean;}
const taskNames:Record<string,string>={reference:'参考生成',auto:'自动判断',edit:'编辑参考视频',extend:'延长参考视频'};
export default function NativeVideoSettings<T extends NativeVideoSettingsValue>({settings,setSettings,model,tasks,onDraftSource}:{settings:T;setSettings:(change:(current:T)=>T)=>void;model:ModelDescriptor;tasks:CreativeTask[];onDraftSource:(task:CreativeTask|null)=>void}){
  const caps=model.capabilities.advanced;if(!caps)return null;
  const value=settings.native||{},promotion=!!value.draftSourceTaskId;
  const update=(change:Partial<NativeVideoOptions>,extra:Partial<T>={})=>setSettings(current=>({...current,...extra,native:{...current.native,...change}}));
  const draftCandidates=tasks.filter(task=>task.mode==='live'&&task.status==='succeeded'&&task.settings?.modelId===model.id&&task.metadata?.native?.draft===true&&Number.isFinite(Date.parse(task.createdAt))&&Date.now()-Date.parse(task.createdAt)<7*86400000);
  const chooseTaskType=(type:string)=>{const edit=type==='edit',extend=type==='extend';update({taskType:type as NativeVideoOptions['taskType'],...(edit?{durationMode:'auto'}:{})},edit||extend?{ratio:'adaptive'} as Partial<T>:{});};
  const bool=(key:'draft'|'promptExtend'|'returnLastFrame'|'watermark'|'webSearch',label:string)=>
    <label className="creation-native-check"><input type="checkbox" disabled={promotion&&['draft','webSearch'].includes(key)} checked={value[key]===true} onChange={event=>update({[key]:event.target.checked},key==='draft'&&event.target.checked?{resolution:caps.draftResolution||'480p'} as Partial<T>:{})}/>{label}</label>;
  return <section className="creation-native-settings" aria-label="模型高级设置"><h3>模型高级设置</h3><p>{model.name} · 只展示此模型支持的选项</p>
    {caps.draft&&<label>从样片生成正式视频<select aria-label="选择已完成的样片" value={value.draftSourceTaskId||''} onChange={event=>{const source=draftCandidates.find(task=>task.id===event.target.value)||null;setSettings(current=>({...current,native:source?{draftSourceTaskId:source.id,durationMode:'auto'}:undefined,...(source?{resolution:caps.draftFinalResolution||'1080p',ratio:source.settings.ratio,audio:source.settings.audio}:{})}));onDraftSource(source);}}><option value="">不使用样片</option>{draftCandidates.map(task=><option key={task.id} value={task.id}>{task.prompt.slice(0,38)||'样片'} · {new Date(task.createdAt).toLocaleString('zh-CN')}</option>)}</select></label>}
    {promotion?<p className="creation-native-notice">复用样片内容与参数；这是一次独立生成。计费开启时最多预占 {model.capabilities.maxGenerationDuration||30} 秒，按真实成片时长退差。</p>:<>
      {caps.taskTypes.length>1&&<label>生成方式<select aria-label="原生视频生成方式" value={value.taskType||'reference'} onChange={event=>chooseTaskType(event.target.value)}>{caps.taskTypes.map(type=><option key={type} value={type}>{taskNames[type]||type}</option>)}</select></label>}
      {caps.automaticDuration&&<label>时长方式<select aria-label="原生视频时长方式" disabled={value.taskType==='edit'} value={value.durationMode||'fixed'} onChange={event=>update({durationMode:event.target.value as 'fixed'|'auto'})}><option value="fixed">使用当前固定时长</option><option value="auto">由模型决定时长</option></select></label>}
      {['edit','extend'].includes(value.taskType||'')&&<p className="creation-native-notice">需要添加真实参考视频，画面比例跟随源视频。{value.taskType==='edit'?'编辑保留模型返回的实际时长。':'延长时长受当前模型单次上限约束。'}</p>}
      {value.durationMode==='auto'&&<p className="creation-native-notice">单次生成，最多预占 {model.capabilities.maxGenerationDuration||30} 秒；成片完成后按真实时长向上取整结算，未使用积分返还。</p>}
      {caps.draft&&bool('draft','生成 480p 样片')}
      {caps.seed&&<label>随机种子<input aria-label="视频随机种子" type="number" min={caps.seed.min} max={caps.seed.max} step={1} placeholder="随机" value={value.seed??''} onChange={event=>update({seed:event.target.value===''?undefined:Number(event.target.value)})}/></label>}
      {caps.promptExtend&&bool('promptExtend','智能扩写提示词')}
      {caps.webSearch&&bool('webSearch','使用联网搜索')}
    </>}
    {caps.outputFormats.length>1&&<label>输出格式<select aria-label="原生视频输出格式" value={value.outputFormat||'mp4'} onChange={event=>update({outputFormat:event.target.value as 'mp4'|'mov'})}>{caps.outputFormats.map(format=><option key={format} value={format}>{format.toUpperCase()}</option>)}</select></label>}
    {caps.returnLastFrame&&bool('returnLastFrame','保存视频尾帧')}
    {caps.watermark&&bool('watermark','包含模型水印')}
    {caps.priority&&<label>任务优先级<input aria-label="原生视频任务优先级" type="number" min={caps.priority.min} max={caps.priority.max} step={1} placeholder="默认" value={value.priority??''} onChange={event=>update({priority:event.target.value===''?undefined:Number(event.target.value)})}/></label>}
    {caps.executionExpiresAfter&&<label>最长等待时间（秒）<input aria-label="原生视频最长等待时间" type="number" min={caps.executionExpiresAfter.min} max={caps.executionExpiresAfter.max} step={1} placeholder="默认" value={value.executionExpiresAfter??''} onChange={event=>update({executionExpiresAfter:event.target.value===''?undefined:Number(event.target.value)})}/></label>}
    <button className="replica-model-option" type="button" onClick={()=>{setSettings(current=>({...current,native:undefined,ratio:current.ratio==='adaptive'?'9:16':current.ratio}));onDraftSource(null);}}>重置高级设置</button>
  </section>;
}
