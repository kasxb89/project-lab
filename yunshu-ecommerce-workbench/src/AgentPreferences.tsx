import { useEffect, useState, type ReactNode } from 'react';
import { Check, Image, SlidersHorizontal, Video } from 'lucide-react';
import type { ModelCatalog, ModelDescriptor } from '../shared/types';
import { validateAgentPreferences, type AgentPreferences as Preferences } from '../shared/agent-preferences.mjs';
import { workspaceRequest } from './workspace-api';
import ModelParameterSettings from './ModelParameterSettings';
import { connectedCreativeModel } from './director-availability.mjs';
import './agent-preferences.css';

type Kind = 'image' | 'video';
type Tab = 'approval' | Kind;
interface Props { value: Preferences; onChange: (value: Preferences) => void; disabled?: boolean; children: ReactNode; }
const tabs: [Tab, string][] = [['approval', '审批偏好'], ['video', '视频偏好'], ['image', '图片偏好']];

// Smart matching may choose any compatible connected model. An explicit group
// must instead share every offered preference; unavailable models add no values.
function preferenceCapabilities(models: ModelDescriptor[], ids: string[] = []) {
  const connected = models.filter(connectedCreativeModel);
  const chosen = ids.length ? ids.map(id => connected.find(model => model.id === id)).filter((model): model is ModelDescriptor => !!model) : connected;
  const missing = ids.some(id => !connected.some(model => model.id === id));
  const available = <T extends string | number>(field: string, read: (model: ModelDescriptor) => T[]): T[] => {
    if(!chosen.length||missing)return [];
    const same=(left:T,right:T)=>typeof left==='string'&&typeof right==='string'?left.toLowerCase()===right.toLowerCase():left===right;
    const values=(ids.length?read(chosen[0]):chosen.flatMap(read)).filter((value,index,list)=>list.findIndex(item=>same(item,value))===index);
    return values.filter(value=>{
      if(ids.length&&!chosen.every(model=>read(model).some(item=>same(item,value))))return false;
      try{validateAgentPreferences({[chosen[0].kind]:{[field]:value}});return true;}catch{return false;}
    });
  };
  return { ratios: available('ratio',model => model.capabilities.ratios), resolutions: available(chosen[0]?.kind==='image'?'imageResolution':'resolution',model => model.capabilities.resolutions), durations: available('duration',model => model.capabilities.staged ? Array.from({length:model.capabilities.staged.maxTargetDuration-model.capabilities.staged.minSegmentDuration+1},(_,i)=>i+model.capabilities.staged!.minSegmentDuration) : model.capabilities.durations), qualities: available('quality',model => model.capabilities.qualities || []), formats: available('format',model => model.capabilities.outputFormats || []), missing };
}

export default function AgentPreferences({ value, onChange, disabled = false, children }: Props) {
  const [tab, setTab] = useState<Tab>('approval'), [models, setModels] = useState<ModelCatalog>({ images: [], videos: [] });
  const [loading, setLoading] = useState(true), [error, setError] = useState(''), [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    setLoading(true); setError('');
    void workspaceRequest<ModelCatalog>('/api/models').then(catalog => {
      if (!Array.isArray(catalog?.images) || !Array.isArray(catalog?.videos)) throw new Error('模型目录格式无效，请重试。');
      if (alive) setModels({ ...catalog, images: catalog.images.filter(connectedCreativeModel), videos: catalog.videos.filter(connectedCreativeModel) });
    }).catch(reason => { if (alive) setError(reason instanceof Error ? reason.message : '模型目录读取失败，请重试。'); }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [attempt]);
  const kind: Kind = tab === 'image' ? 'image' : 'video', pref = value[kind] || {}, catalog = kind === 'image' ? models.images : models.videos;
  const caps = preferenceCapabilities(catalog, pref.modelIds), blocked = disabled || loading || !!error;
  const nativeModel=pref.modelIds?.length===1?catalog.find(model=>model.id===pref.modelIds![0]&&model.protocol==='ycapi'&&model.executionMode==='live'):undefined;
  const preferenceModel=nativeModel?{...nativeModel,paramSchema:Object.fromEntries(Object.entries(nativeModel.paramSchema||{}).filter(([,field])=>field.type!=='string'))}:undefined;
  const nativeDuration=Number(pref.providerParams?.duration??nativeModel?.paramSchema?.duration?.default??4);
  const videoPref=kind==='video'?value.video:undefined;
  const nativeSettings={...pref,modelId:nativeModel?.id,...(nativeModel?.capabilities.staged?{duration:Math.min(15,videoPref?.duration??nativeDuration),targetDuration:videoPref?.targetDuration??videoPref?.duration??nativeDuration}:{})};
  function change(field: string, next: string | number | string[] | undefined) {
    const settings: Record<string, unknown> = { ...pref };
    if (next === undefined || Array.isArray(next) && !next.length) delete settings[field]; else settings[field] = next;
    if (field === 'modelIds') {
      delete settings.providerParams;delete settings.targetDuration;delete settings.count;
      const available = preferenceCapabilities(catalog, Array.isArray(next) ? next : []);
      for (const [key, supported] of Object.entries({ ratio: available.ratios, [kind === 'image' ? 'imageResolution' : 'resolution']: available.resolutions, ...(kind === 'video' ? { duration: available.durations } : { quality: available.qualities, format: available.formats }) })) {
        if (settings[key] !== undefined && !(supported as unknown[]).includes(settings[key])) delete settings[key];
      }
    }
    const result = { ...value };
    if (Object.keys(settings).length) result[kind] = settings; else delete result[kind];
    onChange(result);
  }
  const options = (label: string, field: string, choices: [string | number, string][]) => <fieldset className={'agpref-options'+(choices.length+1>(field==='format'?3:4)?' agpref-options-long':'')}><legend>{label}</legend><div><button type="button" aria-pressed={pref[field as keyof typeof pref] === undefined} disabled={disabled} onClick={() => change(field, undefined)}>智能</button>{choices.map(([option, text]) => <button type="button" key={option} aria-pressed={pref[field as keyof typeof pref] === option} disabled={blocked} onClick={() => change(field, option)}>{text}</button>)}</div></fieldset>;
  return <div className={'agpref-panel agpref-tab-' + tab}>
    <div className="agpref-left"><div className="agpref-tabs" role="tablist" aria-label="偏好类型">{tabs.map(([key, title]) => <button type="button" key={key} id={'agent-preference-tab-' + key} data-preference-tab={key} role="tab" aria-selected={tab === key} aria-controls={'agent-preference-panel-' + key} tabIndex={tab === key ? 0 : -1} onClick={() => setTab(key)} onKeyDown={event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault(); const index = tabs.findIndex(([value]) => value === key), next = event.key === 'Home' ? tabs[0][0] : event.key === 'End' ? tabs.at(-1)![0] : tabs[(index + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length][0];
      setTab(next); event.currentTarget.parentElement?.querySelector<HTMLButtonElement>('[data-preference-tab="' + next + '"]')?.focus();
    }}>{title}</button>)}</div>
      {tab !== 'approval' && <><p className="agpref-model-label">模型选择</p><div className="agpref-models"><button type="button" className={!pref.modelIds?.length ? 'selected' : ''} aria-pressed={!pref.modelIds?.length} disabled={disabled} onClick={() => change('modelIds', undefined)}><SlidersHorizontal size={18}/><span><strong>智能匹配模型</strong><small>由 Agent 根据任务选择合适的模型</small></span></button>{catalog.map(model => <button type="button" key={model.id} aria-label={'偏好' + (kind === 'image' ? '图片' : '视频') + '模型 ' + model.name} aria-pressed={!!pref.modelIds?.includes(model.id)} disabled={blocked || model.executionMode !== 'live'} onClick={() => change('modelIds', pref.modelIds?.includes(model.id) ? pref.modelIds.filter(id => id !== model.id) : [...(pref.modelIds || []), model.id])}><span className="agpref-model-mark" aria-hidden="true">{kind === 'image' ? <Image size={18}/> : <Video size={18}/>}</span><span><strong>{model.name}</strong>{model.executionMode !== 'live' && <small>{'尚未配置'}</small>}</span>{pref.modelIds?.includes(model.id) && <Check size={14}/>}</button>)}</div>{loading && <p role="status" className="agpref-note">正在读取模型…</p>}{error && <p role="alert" className="agpref-error">{error}<button type="button" disabled={loading} onClick={() => setAttempt(value => value + 1)}>重新读取模型</button></p>}{!catalog.length && !loading && !error && <p className="agpref-note">当前没有已接通的{kind === 'image' ? '图片' : '视频'}模型。</p>}{caps.missing && !loading && !error && <p className="agpref-error">部分偏好模型当前不可用，请重新选择或使用智能匹配。</p>}</>}
    </div>
    <div id={'agent-preference-panel-' + tab} className={'agpref-content ' + (tab === 'approval' ? 'agpref-approval-content' : '')} role="tabpanel" aria-labelledby={'agent-preference-tab-' + tab}>
      {tab === 'approval' ? children : <>{!preferenceModel&&<><fieldset className={'agpref-ratios'+(caps.ratios.length+1>(kind==='image'?6:7)?' agpref-ratios-long':'')}><legend>{kind === 'image' ? '图片比例' : '视频比例'}</legend><div><button type="button" aria-pressed={pref.ratio === undefined} disabled={disabled} onClick={() => change('ratio', undefined)}><span className="agpref-ratio-shape smart"/><small>智能</small></button>{caps.ratios.map(ratio => {
        const [w, h] = /^\d+:\d+$/.test(ratio)?ratio.split(':').map(Number):[1,1], width = w >= h ? 38 : 38 * w / h, height = w >= h ? 38 * h / w : 38;
        return <button type="button" key={ratio} aria-label={'偏好' + (kind === 'image' ? '图片' : '视频') + '比例 ' + ratio} aria-pressed={pref.ratio === ratio} disabled={blocked} onClick={() => change('ratio', ratio)}><span className="agpref-ratio-shape" style={{ width, height }}/><small>{ratio}</small></button>;
      })}</div></fieldset>
        {options('分辨率', kind === 'image' ? 'imageResolution' : 'resolution', caps.resolutions.map(resolution => [kind === 'image' ? resolution.toLowerCase() : resolution, resolution.toUpperCase()]))}
        {kind === 'image' ? <>{caps.qualities.length > 0 && options('图片画质', 'quality', caps.qualities.map(quality => [quality, ({ low: '低', medium: '标准', standard: '标准', high: '高', ultra: '超高' } as Record<string, string>)[quality] || quality]))}{caps.formats.length > 0 && options('输出格式', 'format', caps.formats.map(format => [format, format.toUpperCase()]))}</> : <fieldset className="agpref-duration"><legend>视频时长 <span>{value.video?.duration === undefined ? '智能' : value.video.duration + 's'}</span></legend><input type="range" aria-label="偏好视频时长" aria-valuetext={value.video?.duration === undefined ? '智能' : value.video.duration + '秒'} disabled={blocked || !caps.durations.length} min={0} max={Math.max(0, ...caps.durations)} step={1} value={value.video?.duration ?? 0} onKeyDown={event => {
          if (!['ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault(); const supported = [0, ...caps.durations].sort((a, b) => a - b), current = value.video?.duration ?? 0;
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? supported.at(-1) : ['ArrowRight', 'ArrowUp'].includes(event.key) ? supported.find(duration => duration > current) ?? current : [...supported].reverse().find(duration => duration < current) ?? current;
          change('duration', next || undefined);
        }} onChange={event => {
          const wanted = Number(event.target.value), supported = [0, ...caps.durations];
          change('duration', supported.reduce((closest, duration) => Math.abs(duration - wanted) < Math.abs(closest - wanted) ? duration : closest, 0) || undefined);
        }}/></fieldset>}
        </>}
        {preferenceModel&&<ModelParameterSettings model={preferenceModel} settings={nativeSettings} disabled={blocked} showMaterialRequirements={false} showTitle={false} setSettings={update=>{const updated=update(nativeSettings),allowed=kind==='image'?['ratio','imageResolution','quality','format','count','providerParams']:['ratio','resolution','duration','targetDuration','audio','count','providerParams'];const next=Object.fromEntries(allowed.filter(key=>(updated as Record<string,unknown>)[key]!==undefined).map(key=>[key,(updated as Record<string,unknown>)[key]]));onChange({...value,[kind]:{modelIds:pref.modelIds,...next}});}}/>}
        <p className="agpref-note">ⓘ 智能：由 Agent 根据任务选择合适的配置。单模型可设置原生参数；多模型仅显示共同支持的选项。</p></>}
    </div>
  </div>;
}
