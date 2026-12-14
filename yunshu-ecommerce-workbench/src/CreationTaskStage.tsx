import { useEffect, useRef, useState } from 'react';
import { ChevronRight, Clock3, Pause, Play, RotateCcw, Square } from 'lucide-react';
import type { Asset } from '../shared/types';
import type { CreativeTask } from './workspace-api';
import { createPixelFilm } from './creation-pixel-film.mjs';
import './creation-task-stage.css';

function elapsedLabel(createdAt: string, now: number) {
  const created = Date.parse(createdAt);
  if (!Number.isFinite(created)) return null;
  const seconds = Math.max(0, Math.floor((now - created) / 1000));
  const hours = Math.floor(seconds / 3600), minutes = Math.floor(seconds / 60) % 60;
  return (hours ? String(hours).padStart(2, '0') + ':' : '') + String(minutes).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0');
}

type Props = {
  task: CreativeTask;
  modelName?: string;
  disabled?: boolean;
  onCancel?: () => void;
  referenceAssets?: Asset[];
};

/** References in motion are a waiting view, never a generated output or a predicted progress value. */
export default function CreationTaskStage({ task, modelName, disabled, onCancel, referenceAssets = [] }: Props) {
  const [now, setNow] = useState(Date.now);
  const [paused, setPaused] = useState(() => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [canvasError, setCanvasError] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null), pausedRef = useRef(paused);
  const controls = useRef<{ sync: () => void; restart: () => void } | null>(null);
  // Polling replaces asset objects every second; stable source identity keeps the loop continuous.
  const sourceSignature = JSON.stringify(referenceAssets.filter(asset => !asset.archived && /^(image|video)\//.test(asset.mime)).slice(0, 3).map(asset => ({ id: asset.id, url: asset.url, mime: asset.mime })));
  useEffect(() => {
    const timer = setInterval(() => { if (!document.hidden) setNow(Date.now()); }, 1000);
    return () => clearInterval(timer);
  }, [task.id]);
  useEffect(() => {
    pausedRef.current = paused;
    controls.current?.sync();
  }, [paused]);
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    let disposed = false, broken = false, onScreen = true, frame = 0, time = 0, last = 0, painted = 0;
    let effect: ReturnType<typeof createPixelFilm> | undefined;
    const cancel = () => { cancelAnimationFrame(frame); frame = 0; last = 0; };
    const paint = () => {
      if (disposed || broken) return;
      try { effect?.draw(time); }
      catch { broken = true; cancel(); setCanvasError(true); }
    };
    const canRun = () => !disposed && !broken && !pausedRef.current && !document.hidden && onScreen;
    const tick = (stamp: number) => {
      frame = 0;
      if (!canRun()) { last = 0; return; }
      if (last) time += Math.min(.1, (stamp - last) / 1000);
      last = stamp;
      if (stamp - painted >= 1000 / 30) { paint(); painted = stamp; }
      if (canRun()) frame = requestAnimationFrame(tick);
    };
    const sync = () => { cancel(); paint(); if (canRun()) frame = requestAnimationFrame(tick); };
    const fit = () => {
      if (disposed) return;
      const rect = element.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5, 1280 / Math.max(rect.width, rect.height));
      const width = Math.max(1, Math.round(rect.width * dpr)), height = Math.max(1, Math.round(rect.height * dpr));
      if (element.width !== width || element.height !== height) { element.width = width; element.height = height; }
      paint();
    };
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
    const reduced = (event: MediaQueryListEvent) => { if (event.matches) { pausedRef.current = true; setPaused(true); sync(); } };
    setCanvasError(false);
    try { effect = createPixelFilm(element, JSON.parse(sourceSignature), { onReady: paint }); }
    catch { broken = true; setCanvasError(true); }
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    const visibility = new IntersectionObserver(entries => { onScreen = entries[0]?.isIntersecting !== false; sync(); }, { threshold: .01 });
    visibility.observe(element);
    document.addEventListener('visibilitychange', sync);
    reduce.addEventListener('change', reduced);
    const controller = { sync, restart: () => { time = 0; last = 0; sync(); } };
    controls.current = controller;
    fit(); sync();
    return () => {
      disposed = true; cancel(); observer.disconnect(); visibility.disconnect();
      document.removeEventListener('visibilitychange', sync); reduce.removeEventListener('change', reduced);
      effect?.dispose(); if (controls.current === controller) controls.current = null;
    };
  }, [sourceSignature]);

  const settings = task.settings;
  const displayTool = task.tool;
  const image = displayTool === 'image' || displayTool === 'image-set';
  const text = displayTool === 'prompt' || displayTool === 'director' || displayTool === 'image-plan';
  const video = displayTool === 'video' || displayTool === 'clone';
  const queued = task?.status === 'queued';
  const progress = task && typeof task.progress === 'number' && Number.isFinite(task.progress) && task.progress > 0 ? Math.min(100, Math.max(0, task.progress)) : null;
  const elapsed = elapsedLabel(task.createdAt, now);
  const specs = (image || video ? [video && settings.characterReplacement === true ? '沿用原视频' : settings.ratio, image ? settings.imageResolution : settings.resolution, video && Number.isFinite(settings.duration) ? `${Number(settings.duration.toFixed(3))} 秒` : null] : [])
    .filter((value): value is string => typeof value === 'string' && value.length > 0 && value.length < 40);
  const events = (task?.events || []).filter(event => typeof event.message === 'string' && event.message.trim()).slice(-2).reverse();
  const title = `${modelName || (image ? '图片' : text ? '内容' : '视频')}${queued ? ' 等待生成' : ' 生成中'}`;
  return <section className={'creation-task-stage' + (paused ? ' is-motion-paused' : '')} aria-label="生成任务状态">
    <div className="creation-stage-film" aria-hidden="true"><canvas ref={canvas} />{canvasError && <p className="creation-stage-canvas-fallback">当前浏览器无法绘制动效，任务状态仍会正常更新。</p>}</div>
    <div className="creation-stage-body">
      <h3 className="creation-stage-title" role="status">{title}</h3>
      {specs.length > 0 && <div className="creation-stage-specs">{specs.map((spec, index) => <span key={index}>{spec}</span>)}</div>}
      <p className="creation-stage-reference-note">正在等待生成结果，完成后自动显示{image ? '图片' : text ? '内容' : '视频'}。</p>
      <div className="creation-stage-controls">
        <button type="button" className="creation-stage-motion" disabled={canvasError} aria-label={paused ? '继续动效' : '暂停动效'} aria-pressed={paused} onClick={() => setPaused(value => !value)}>{paused ? <Play size={13} /> : <Pause size={13} />}<span>{paused ? '继续动效' : '暂停动效'}</span></button>
        <button type="button" className="creation-stage-replay" disabled={canvasError} onClick={() => { controls.current?.restart(); setPaused(false); }}><RotateCcw size={13} /><span>重播</span></button>
      </div>
      <details className="creation-stage-task-details">
        <summary><span className="creation-stage-current"><ChevronRight size={12}/><span>{task.stage || (queued ? '等待任务执行' : '正在生成作品')}</span></span>{elapsed && <span className="creation-stage-elapsed"><Clock3 size={12} />{elapsed}</span>}</summary>
        <div className="creation-stage-progress" role="progressbar" aria-label="任务生成进度" aria-valuemin={0} aria-valuemax={100} {...(progress === null ? { 'aria-valuetext': queued ? '等待执行' : '等待生成结果' } : { 'aria-valuenow': progress })}>{progress !== null && <span style={{ transform: `scaleX(${progress / 100})` }} />}</div>
        <p className="creation-stage-progress-caption">{progress === null ? '等待服务商返回实际进度' : Math.round(progress) + '%'}</p>
        {events.length > 0 && <ol className="creation-stage-events" aria-label="最近任务动态">{events.map((event, index) => <li key={event.time + ':' + index}><span>{event.message}</span>{Number.isFinite(Date.parse(event.time)) && <time dateTime={event.time}>{new Date(event.time).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</time>}</li>)}</ol>}
        <footer className="creation-stage-footer"><span title={task.id}>任务 {task.id.slice(0, 8)}</span>{onCancel && <button type="button" disabled={disabled} onClick={onCancel}><Square size={11} />取消任务</button>}</footer>
      </details>
    </div>
  </section>;
}
