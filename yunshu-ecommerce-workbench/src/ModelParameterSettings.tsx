import type { ModelDescriptor, ModelParameterValue } from '../shared/types';
import { modelMaterialRequirements, modelParameterFields, updateModelParameter, type ModelParameterSettingsValue, type PresentedModelParameter } from '../shared/model-parameter-settings.mjs';
import { stagedVideoTargetDurationRange, validStagedVideoTargetDuration, videoDurationHint } from '../shared/video-duration-limits.mjs';
import { modelParameterDescription, modelParameterOptionLabel } from './model-parameter-copy.mjs';
import './model-parameters.css';

export interface ModelParameterSettingsProps<T extends ModelParameterSettingsValue> {
  settings: T;
  setSettings: (change: (current: T) => T) => void;
  model?: ModelDescriptor;
  compact?: boolean;
  disabled?: boolean;
  showTitle?: boolean;
  showMaterialRequirements?: boolean;
}

function matching(value: ModelParameterValue | undefined, candidate: string | number | boolean): boolean {
  return value === candidate || value !== undefined && !Array.isArray(value) && String(value).toLowerCase() === String(candidate).toLowerCase();
}

function fileSizeLimit(bytes: number): string {
  if (bytes % (1024 * 1024) === 0) return `${bytes / (1024 * 1024)} MiB`;
  if (bytes % 1_000_000 === 0) return `${bytes / 1_000_000} MB`;
  return `${bytes.toLocaleString('zh-CN')} 字节`;
}

function Field({ field, disabled, change, integerCount = false }: { field: PresentedModelParameter; disabled: boolean; change: (value: ModelParameterValue | undefined) => void; integerCount?: boolean }) {
  const values = Array.isArray(field.value) ? field.value : [];
  const errorId = `model-parameter-error-${field.key}`;
  const selectValue = field.options.findIndex(option => matching(field.value, option.value));
  const invalidIntegerCount = integerCount && field.value !== undefined && !Number.isInteger(field.value);
  const invalid = field.invalid || invalidIntegerCount;
  const common = { disabled: disabled || field.disabled, 'aria-label': field.label, 'aria-invalid': invalid || undefined, 'aria-describedby': invalid ? errorId : undefined };
  let control;
  if (field.type === 'readonly') {
    control = <p role="status">{String(field.value ?? '')}</p>;
  } else if (field.type === 'bool') {
    control = <div className="replica-setting-options">
      {[true, false].map(value => <button key={String(value)} type="button" disabled={common.disabled} aria-label={`${field.label} ${value ? field.key === 'generate_audio' ? '含音频' : '开启' : field.key === 'generate_audio' ? '静音' : '关闭'}`} aria-pressed={field.value === value} className={field.value === value ? 'selected' : ''} onClick={() => change(value)}>{value ? field.key === 'generate_audio' ? '含音频' : '开启' : field.key === 'generate_audio' ? '静音' : '关闭'}</button>)}
    </div>;
  } else if (field.type === 'multi_enum') {
    control = <div className="replica-setting-options">{field.options.map((option, index) => {
      const selected = values.some(value => matching(value, option.value));
      return <button key={index} type="button" disabled={common.disabled} title={modelParameterDescription(option.description) || undefined} aria-pressed={selected} className={selected ? 'selected' : ''} onClick={() => change(selected ? values.filter(value => !matching(value, option.value)) : [...values, option.value])}>{modelParameterOptionLabel(option.label)}</button>;
    })}</div>;
  } else if (field.options.length || field.type === 'enum') {
    control = field.options.length > 8 ? <select {...common} value={selectValue < 0 ? '' : selectValue} onChange={event => { const option = field.options[Number(event.target.value)]; if (option) change(option.value); }}><option value="" disabled>请选择{field.label}</option>{field.options.map((option, index) => <option key={index} value={index} title={modelParameterDescription(option.description) || undefined}>{modelParameterOptionLabel(option.label)}</option>)}</select> :
      <div className="replica-setting-options">{field.options.map((option, index) => <button key={index} type="button" disabled={common.disabled} aria-label={`${field.label} ${modelParameterOptionLabel(option.label)}`} title={modelParameterDescription(option.description) || undefined} aria-pressed={matching(field.value, option.value)} className={matching(field.value, option.value) ? 'selected' : ''} onClick={() => change(option.value)}>{modelParameterOptionLabel(option.label)}</button>)}</div>;
  } else if (['int', 'float', 'number'].includes(field.type)) {
    control = <input {...common} type="number" inputMode={integerCount ? 'numeric' : undefined} min={field.min} max={field.max} step={integerCount ? 1 : field.step} value={typeof field.value === 'number' || typeof field.value === 'string' ? field.value : ''} placeholder={field.required ? '请输入' : '默认'} onChange={event => change(event.target.value === '' ? undefined : Number(event.target.value))}/>;
  } else {
    control = <textarea {...common} rows={field.key.includes('prompt') ? 3 : 1} value={typeof field.value === 'string' ? field.value : ''} placeholder={field.required ? '请输入' : '默认'} onChange={event => change(event.target.value)}/>;
  }
  return <fieldset className="creation-model-parameter"><legend>{field.label}{field.required ? ' *' : ''}</legend>{control}{field.description && <small>{modelParameterDescription(field.description)}</small>}{invalid && <p id={errorId} role="alert">{invalidIntegerCount ? '生成数量必须是整数，不支持小数。' : field.value === undefined ? `请选择${field.label}` : `已保存的${field.label}不适用于当前选项，请重新选择。`}</p>}</fieldset>;
}

export default function ModelParameterSettings<T extends ModelParameterSettingsValue>({ settings, setSettings, model, compact = false, disabled = false, showTitle = true, showMaterialRequirements = true }: ModelParameterSettingsProps<T>) {
  if (!model) return <section className="replica-settings" aria-label="模型参数"><p role="status">请先选择模型，参数将按所选模型显示。</p></section>;
  if(model.executionMode==='mock')return <p role="alert">正式环境禁止模拟模型，请选择已配置的真实接口。</p>;
  const isH3 = ['minimax-h3', 'ycapi-minimax-h3'].includes(model.id);
  const durationLabel = (seconds: string | number | boolean) => Number(seconds) <= 90 ? `${seconds}秒` : Number(seconds) % 30 === 0 ? `${Number(seconds) / 60}min` : `${Math.floor(Number(seconds) / 60)}min${Number(seconds) % 60}s`;
  const longDurationPresets = [120, 150, 180, 210, 240];
  const fields = modelParameterFields(model, settings).map(field => isH3 && field.key === 'duration' ? {
    ...field,
    // Presets only affect the picker. Keep an exact saved custom target available
    // instead of replacing it with a neighbouring preset or changing its quote.
    options: field.options.filter(option => Number(option.value) <= 90 || longDurationPresets.includes(Number(option.value)) || matching(field.value, option.value)).map(option => ({ ...option, label: `${durationLabel(option.value)}${Number(option.value) > 90 && !longDurationPresets.includes(Number(option.value)) ? '（已保存）' : ''}` })),
  } : field), materials = modelMaterialRequirements(model, settings);
  const targetRange = stagedVideoTargetDurationRange(model);
  const targetDuration = settings.targetDuration ?? settings.duration;
  const targetField: PresentedModelParameter | undefined = targetRange ? { key: 'targetDuration', label: '目标成片时长（秒）', type: 'int', required: true, description: `${isH3 && typeof targetDuration === 'number' && Number.isInteger(targetDuration) ? `目标成片：${durationLabel(targetDuration)}。` : ''}每段最多 15 秒，按镜头和对白安全边界分段生成，再按镜头顺序拼接；最长 240 秒、最多 16 段。末段按剩余时长，不足 4 秒时按原生最短时长生成后裁剪。费用以当前账号实时核价为准。`, value: targetDuration, options: [], min: targetRange.min, max: targetRange.max, step: 1, disabled: false, invalid: !validStagedVideoTargetDuration(targetDuration, model) } : undefined;
  const durationHint = videoDurationHint(model, settings.resolution || '');
  const executionIssues=(model.executionIssues||[]).filter(issue=>issue.mode===settings.providerParams?.mode);
  const longCountIssue=model.id==='ycapi-minimax-h3'&&Number(targetDuration)>15&&Number(settings.providerParams?.count??settings.count??1)>1;
  const locked = disabled || model.executionMode === 'unavailable';
  return <section className={`replica-settings creation-model-parameters${compact ? ' compact' : ''}`} aria-label={`${model.name}参数`}>
    {showTitle && <h3>{model.name} · 参数设置</h3>}
    {model.executionMode === 'unavailable' && <p role="status">此模型尚未连接，完成服务配置后才能生成。</p>}
    {executionIssues.map(issue=><p key={issue.mode} role="alert">{issue.message}</p>)}
    {longCountIssue&&<p role="alert">H3 拼接长片每次只能生成 1 条，请将生成数量改为 1。</p>}
    {targetField && <Field field={targetField} disabled={locked} change={value => setSettings(current => { const targetDuration = typeof value === 'number' ? value : undefined; const nativeDuration = typeof targetDuration === 'number' && targetDuration >= 4 ? Math.min(15, targetDuration) : current.duration; return { ...current, targetDuration, ...(nativeDuration !== undefined ? { duration: nativeDuration, providerParams: { ...current.providerParams, duration: String(nativeDuration) } } : {}) }; })}/>}
    {fields.map(field => <Field key={`${model.id}:${field.key}`} field={targetRange && field.key === 'duration' ? Number(targetDuration) > 15 ? { ...field, label: '单次生成时长', type: 'readonly', value: '每段最多 15 秒，按镜头和对白安全边界切分（末段按剩余时长）', invalid: false, disabled: true } : { ...field, label: '单次生成时长' } : field} integerCount={isH3 && field.key === 'count'} disabled={locked} change={value => setSettings(current => updateModelParameter(current, model, field.key, value))}/>)}
    {model.id==='ycapi-minimax-h3'&&model.kind==='video'&&model.protocol==='ycapi'&&!model.retailOffers&&!model.paramSchema?.generate_audio&&<fieldset className="creation-model-parameter"><legend>音频</legend><div className="replica-setting-options">{[true,false].map(value=><button key={String(value)} type="button" disabled={locked} aria-label={'音频 '+(value?'含音频':'静音')} aria-pressed={(settings.audio!==false)===value} className={(settings.audio!==false)===value?'selected':''} onClick={()=>setSettings(current=>({...current,audio:value}))}>{value?'含音频':'静音'}</button>)}</div><small>静音会移除成片音轨。</small></fieldset>}
    {!fields.length && <p>当前模型没有可调参数。</p>}
    {durationHint && <small>{durationHint}</small>}
    {showMaterialRequirements && materials.length > 0 && <div className="creation-model-material-requirements" aria-label="当前模式素材要求">{materials.map(material => <p key={material.key}><strong>{material.label}：</strong>{material.min > 0 ? `至少 ${material.min} 个，` : '可选，'}最多 {material.max} 个{material.formats.length ? `；${material.formats.join(' / ').toUpperCase()}` : ''}{material.maxBytes ? `；单个不超过 ${fileSizeLimit(material.maxBytes)}` : ''}{material.maxDuration ? `；合计不超过 ${material.maxDuration} 秒` : ''}{material.nativeMaxBytes && material.transportMaxBytes && material.nativeMaxBytes > material.transportMaxBytes ? <small>模型原生上限 {fileSizeLimit(material.nativeMaxBytes)}；当前上传接口上限 {fileSizeLimit(material.transportMaxBytes)}。</small> : null}<small>{modelParameterDescription(material.description)}</small></p>)}</div>}
  </section>;
}
