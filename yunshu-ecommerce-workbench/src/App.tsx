import { copyBrowserText } from './browser-clipboard.mjs';
import { workspaceStorageKey, workspaceFetch } from './workspace-client.mjs';
import { useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, ArrowLeft, ArrowRight, ArrowUp, ArrowDown, Scissors, Trash2, AudioLines, Check, CheckCircle2, ChevronDown, ChevronRight, CircleHelp, Clapperboard, Clock3, Copy, Download, Film, FolderOpen, ImagePlus, Layers3, LoaderCircle, Menu, MoreHorizontal, Package, Play, Plus, RotateCcw, ScanLine, Settings2, Sparkles, Upload, UserRound, WandSparkles, X } from 'lucide-react';
import type { Asset, AssetKind, Job, Project, ProviderInfo, Scene, VideoSettings } from '../shared/types';
import { DEFAULT_OPTIONS, DEFAULT_SETTINGS } from '../shared/types';
import { api } from './api';
import { rejectSimulation } from './production-response.mjs';
import { workspaceApi, type CreativeTask, type WorkspaceRecord } from './workspace-api';
import RoleSelector from './RoleSelector';
import CreativeQuoteDetails from './CreativeQuoteDetails';
import { validCreativeQuote, type CreativeQuote } from './account-api';
import { assetAlias, buildPrompt, downloadJson, extractFrames, formatBytes, formatDuration, inspectAudio, inspectVideo, validateMediaFile } from './media';

type Tab = 'reference' | 'storyboard' | 'result';
type Modal = 'projects' | 'assets' | 'help' | null;
const labels: Record<string, string> = { image: '图片', reference: '参考视频', product: '商品', person: '人物', background: '背景', audio: '音频', frame: '关键帧' };
const jobLabels = { queued: '等待中', running: '进行中', succeeded: '已完成', failed: '失败', cancelled: '已取消' };
const isActive = (job: Job) => ['queued', 'running'].includes(job.status);
const now = () => new Date().toISOString();
const emptyProject = (): Project => ({ id: '', title: '未命名复刻项目', createdAt: now(), updatedAt: now(), status: 'draft', assetIds: [], frameIds: [], instruction: '', settings: { ...DEFAULT_SETTINGS }, options: { ...DEFAULT_OPTIONS } });
const editable = (p: Project) => ({ title: p.title, referenceId: p.referenceId || null, assetIds: p.assetIds, assetRoles: p.assetRoles || {}, roleIds: p.roleIds || [], speech: p.speech, frameIds: p.frameIds, instruction: p.instruction, settings: p.settings, options: p.options, analysis: p.analysis || null, result: p.result || null, sceneOutputs: p.sceneOutputs || {} } as unknown as Partial<Project>);
const timeLabel = (date: string) => new Date(date).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
const DEFAULT_STAGED_LIMITS = { maxDuration: 240, maxReferenceDuration: 120, maxScenes: 60, maxSceneDuration: 15, highResolutionMaxSceneDuration: 15 };
type GenerationPhase = 'images' | 'videos' | 'compose' | 'all';
type ProjectSpeechReview = {projectId:string;expectedUpdatedAt:string;signature:string;prompt:string;knownTaskIds:string[];quote:CreativeQuote;unknown?:boolean};
const phaseLabels: Record<GenerationPhase, string> = { images: '生成分镜图', videos: '生成分镜视频', compose: '合成成片', all: '完整生成' };
const jobTab = (job: Job): Tab => job.kind === 'analysis' || ['images','videos'].includes(job.operation?.phase || '') ? 'storyboard' : 'result';
const jobTitle = (job: Job) => job.kind === 'analysis' ? '脚本与分镜分析' : `${phaseLabels[job.operation?.phase || 'all']}${job.operation?.sceneId ? ' · 单镜' : ''}`;
const roundTime = (value: number) => Math.round(value * 1000) / 1000;
function sourceRange(item: Scene, targetDuration: number, referenceDuration: number) {
  const scale = referenceDuration / Math.max(0.001, targetDuration);
  return { sourceStart: item.sourceStart ?? Math.min(referenceDuration, roundTime(item.start * scale)), sourceEnd: item.sourceEnd ?? Math.min(referenceDuration, roundTime(item.end * scale)) };
}
function continuousScenes(items: Scene[], duration: number): Scene[] {
  if (!items.length) return items;
  const weights = items.map(item => Math.max(0.001, Number.isFinite(item.end - item.start) ? item.end - item.start : 1));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let cursor = 0;
  return items.map((item, index) => {
    const end = index === items.length - 1 ? duration : roundTime(cursor + weights[index] / total * duration);
    const next = { ...item, start: cursor, end }; cursor = end; return next;
  });
}
const jobMode = (job: Job) => job.mode || job.result?.mode || (job.kind === 'analysis' ? job.snapshot.analysis?.mode : undefined) || 'unavailable';
function canResumeJob(job: Job) {
  if (job.status !== 'failed' || job.kind !== 'generation' || jobMode(job) !== 'live') return false;
  const checkpoint = job.checkpoint;
  if (checkpoint?.staged) {
    const staged = checkpoint.staged as { imageTasks?: Record<string, unknown>; imageOutputs?: Record<string, unknown>; imagePending?: string[]; videoTasks?: Record<string, unknown>; videoOutputs?: Record<string, unknown>; videoPending?: string[] };
    if (staged.imagePending?.some(id => !staged.imageTasks?.[id] && !staged.imageOutputs?.[id])) return false;
    if (staged.videoPending?.some(id => !staged.videoTasks?.[id] && !staged.videoOutputs?.[id])) return false;
    return [staged.imageTasks, staged.imageOutputs, staged.videoTasks, staged.videoOutputs].some(items => items && Object.keys(items).length > 0);
  }
  if (checkpoint?.videoPending && !checkpoint.videoTaskId) return false;
  if (checkpoint?.imagePending?.some(id => !checkpoint.imageTasks[id] && !checkpoint.imageOutputs[id])) return false;
  const scenes = job.snapshot.analysis?.scenes || [];
  return Boolean(checkpoint?.videoTaskId || Object.keys(checkpoint?.imageTasks || {}).length ||
    (scenes.length && scenes.every(scene => checkpoint?.imageOutputs[scene.id])) ||
    (!checkpoint && job.events.some(event => /^分镜图片 \d+\/\d+ · 上游生图任务已提交（[a-zA-Z0-9_-]+）$/.test(event.message))));
}

function timelineError(project: Project) {
  if (!project.referenceId) return '请先添加参考视频';
  if (!project.analysis?.scenes.length) return '请先分析参考视频，获得脚本和分镜';
  let end = 0;
  for (const scene of project.analysis.scenes) {
    if (Math.abs(scene.start - end) > 0.005 || scene.end <= scene.start) return '请检查分镜时间：从 0 秒开始，连续排列，不能重叠或留空';
    if (!scene.description.trim() || !scene.replacementPrompt.trim()) return '请为每个分镜补充画面描述和生成提示词';
    end = scene.end;
  }
  return Math.abs(end - project.settings.duration) > 0.005 ? `分镜需要完整覆盖 ${project.settings.duration} 秒目标时长` : '';
}

function liveGenerationError(project: Project, reference: Asset | undefined, limits: typeof DEFAULT_STAGED_LIMITS) {
  if (project.settings.resolution === '720p') return '这个旧项目使用 720p；真实生成请改选 768P。';
  if (!['480p', '768P', '1080p', '2K'].includes(project.settings.resolution)) return '真实生成支持 480p、768P、1080p 或 2K，请修改分辨率。';
  if (!Number.isInteger(project.settings.duration) || project.settings.duration < 4 || project.settings.duration > limits.maxDuration) return `目标成片时长需为 4–${limits.maxDuration} 秒的整数。`;
  if (reference && (!reference.duration || !Number.isFinite(reference.duration))) return '无法确定参考视频时长，请重新上传后再生成。';
  if (reference && reference.duration! > limits.maxReferenceDuration) return `分阶段生成支持最长 ${limits.maxReferenceDuration} 秒参考视频，请先截短素材。`;
  if ((project.analysis?.scenes.length || 0) > limits.maxScenes) return `最多支持 ${limits.maxScenes} 个分镜，请删除或合并分镜。`;
  const maximum = ['1080p', '2K'].includes(project.settings.resolution) ? limits.highResolutionMaxSceneDuration : limits.maxSceneDuration;
  if (project.analysis?.scenes.some(item => item.end - item.start > maximum + 0.005)) return `每个分镜最长 ${maximum} 秒，请拆分超长镜头。`;
  return '';
}

export default function App() {
  const [project, setProject] = useState<Project>(emptyProject);
  const [projects, setProjects] = useState<Project[]>([]);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [tab, setTab] = useState<Tab>('reference');
  const [modal, setModal] = useState<Modal>(null);
  const [busy, setBusy] = useState('');
  const [saving, setSaving] = useState<'saved' | 'pending' | 'saving' | 'error'>('saved');
  const [toast, setToast] = useState<{ message: string; error?: boolean } | null>(null);
  const [booting, setBooting] = useState(true);
  const [connected, setConnected] = useState(true);
  const [mode, setMode] = useState<'live' | 'unavailable'>('unavailable');
  const [configured, setConfigured] = useState(false);
  const [analysisMode, setAnalysisMode] = useState<'live' | 'unavailable'>('unavailable');
  const [imageProvider, setImageProvider] = useState<'toapis' | 'poryf'>('toapis');
  const [missing, setMissing] = useState<string[]>([]);
  const [limits, setLimits] = useState(DEFAULT_STAGED_LIMITS);
  const [frameSampling, setFrameSampling] = useState<6 | 'per-second'>(6);
  const [staleNotice, setStaleNotice] = useState('');
  const [durationInput, setDurationInput] = useState('12');
  const [selectedScene, setSelectedScene] = useState(0);
  const [selectedJob, setSelectedJob] = useState('');
  const [mobilePanel, setMobilePanel] = useState<'editor' | 'preview' | 'queue'>('editor');
  const [voiceRoles, setVoiceRoles] = useState<WorkspaceRecord[]>([]);
  const [speechTask, setSpeechTask] = useState<CreativeTask | null>(null);
  const [speechReview, setSpeechReview] = useState<ProjectSpeechReview | null>(null);
  const speechOperation = useRef(false), speechAlive = useRef(true);
  useEffect(() => { speechAlive.current = true; return () => { speechAlive.current = false; }; }, []);
  const [dragging, setDragging] = useState(false);
  const projectRef = useRef(project);
  const assetsRef = useRef(assets);
  const dirtyRef = useRef(false);
  const revision = useRef(0);
  const saveChain = useRef<Promise<unknown>>(Promise.resolve());
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const inputRef = useRef<HTMLInputElement>(null);
  const uploadKind = useRef<AssetKind>('reference');
  const completeSeen = useRef(new Set<string>());
  const transitioning = useRef(false);

  const notify = (message: string, error = false) => setToast({ message, error });
  const replaceProject = (next: Project) => {
    rejectSimulation(next);
    if (saveTimer.current) clearTimeout(saveTimer.current);
    dirtyRef.current = false; revision.current++;
    projectRef.current = next; setProject(next); setSaving('saved'); setStaleNotice('');
    try { if (next.id) localStorage.setItem(workspaceStorageKey('reframe.activeProject'), next.id); } catch { /* Persistence still works through the server when browser storage is unavailable. */ }
  };
  const update = (patch: Partial<Project>) => {
    const current = projectRef.current;
    const invalidatesAll = ['referenceId','frameIds','assetIds','assetRoles','instruction','settings','options'].some(key => key in patch);
    const changedScenes = patch.analysis && current.analysis ? patch.analysis.scenes.filter(item => JSON.stringify(item) !== JSON.stringify(current.analysis!.scenes.find(old => old.id === item.id))).map(item => item.id) : [];
    const analysisChanged = 'analysis' in patch && JSON.stringify(patch.analysis) !== JSON.stringify(current.analysis);
    const outputs = { ...(patch.sceneOutputs ?? current.sceneOutputs ?? {}) };
    if (invalidatesAll) Object.keys(outputs).forEach(id => delete outputs[id]);
    else if (analysisChanged) {
      for (const id of Object.keys(outputs)) if (changedScenes.includes(id) || !patch.analysis?.scenes.some(item => item.id === id)) delete outputs[id];
    }
    const invalidatesResult = invalidatesAll || analysisChanged || 'speech' in patch;
    if (invalidatesResult && (current.result || Object.keys(current.sceneOutputs || {}).length)) {
      setStaleNotice('草稿已修改，旧输出已过期。请重做受影响的分镜，再合成成片。'); setSelectedJob('');
    }
    const next = { ...current, ...patch, sceneOutputs: outputs, ...(invalidatesResult ? { result: undefined } : {}), updatedAt: now() };
    projectRef.current = next; dirtyRef.current = true; revision.current++;
    setProject(next); setSaving('pending');
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => { void saveNow().catch(error => notify(error.message, true)); }, 700);
  };
  async function saveNow(): Promise<Project> {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    const operation = saveChain.current.catch(() => {}).then(async () => {
      const draft = projectRef.current;
      if (!dirtyRef.current) return draft;
      const rev = revision.current;
      setSaving('saving');
      try {
        const saved = draft.id ? await api.save(draft.id, editable(draft)) : await api.create(editable(draft));
        if (revision.current === rev) {
          dirtyRef.current = false;
          projectRef.current = saved;
          setProject(projectRef.current); setSaving('saved');
        } else if (!projectRef.current.id) {
          projectRef.current = { ...projectRef.current, id: saved.id }; setProject(projectRef.current);
        }
        setProjects(list => [saved, ...list.filter(item => item.id !== saved.id)]);
        return saved;
      } catch (error) { setSaving('error'); throw error; }
    });
    saveChain.current = operation;
    return operation;
  }
  useEffect(() => {
    let alive = true;
    Promise.all([api.projects(), api.assets(), api.jobs(), api.providers()]).then(([ps, as, js, provider]) => {
      if (!alive) return;
      setProjects(ps); setAssets(as); assetsRef.current = as; setJobs(js); setMode(provider.mode === 'live' ? 'live' : 'unavailable'); setConfigured(provider.configured);
      setAnalysisMode(provider.analysisMode === 'live' ? 'live' : 'unavailable'); setImageProvider(provider.imageProvider || 'toapis'); setMissing(provider.missing || []); setLimits({ ...DEFAULT_STAGED_LIMITS, ...provider.stagedLimits });
      js.filter(job => !isActive(job)).forEach(job => completeSeen.current.add(job.id));
      let activeId: string | null = null;
      try { activeId = localStorage.getItem(workspaceStorageKey('reframe.activeProject')); } catch { /* Fall back to the project list. */ }
      const active = ps.find(p => p.id === activeId) || ps[0];
      if (active) { replaceProject(active); if (active.result) setTab('result'); else if (active.analysis) setTab('storyboard'); }
    }).catch(error => { if (alive) { setConnected(false); notify(`无法连接本地服务：${error.message}`, true); } }).finally(() => alive && setBooting(false));
    return () => { alive = false; if (saveTimer.current) clearTimeout(saveTimer.current); };
  }, []);
  useEffect(() => {
    if (!toast || toast.error) return;
    const timer = setTimeout(() => setToast(null), 5500); return () => clearTimeout(timer);
  }, [toast]);
  useEffect(() => setDurationInput(String(project.settings.duration)), [project.settings.duration]);
  useEffect(() => {
    let alive = true; setSpeechTask(null);
    void Promise.all([workspaceApi.records('role'), workspaceApi.tasks()]).then(([roles, tasks]) => {
      if (!alive) return;
      setVoiceRoles(roles.filter(role => !role.archived && role.data.authorized && role.data.voice?.id));
      setSpeechTask(tasks.find(task => task.tool === 'speech' && task.metadata?.projectId === project.id && ['queued','running'].includes(task.status)) || null);
    }).catch(error => { if (alive) notify(error.message, true); });
    return () => { alive = false; };
  }, [project.id]);
  useEffect(() => {
    if (!speechTask || !['queued','running'].includes(speechTask.status)) return;
    let alive = true;
    const poll = async () => {
      try {
        const task = await workspaceApi.task(speechTask.id); if (!alive) return;
        if (task.status === 'succeeded' && task.metadata?.projectId === projectRef.current.id) {
          const rev = revision.current; const [fresh, nextAssets] = await Promise.all([api.project(projectRef.current.id), api.assets()]);
          if (!alive || dirtyRef.current || revision.current !== rev || fresh.id !== projectRef.current.id) return;
          replaceProject(fresh); assetsRef.current = nextAssets; setAssets(nextAssets); notify('各镜头角色配音已保存，请试听后合成成片。');
        } else if (task.status === 'failed') notify(task.error || '角色配音失败', true);
        if (alive) setSpeechTask(task);
      } catch (error) { if (alive) notify((error as Error).message, true); }
    };
    const timer = setInterval(() => void poll(), 1200); return () => { alive = false; clearInterval(timer); };
  }, [speechTask?.id, speechTask?.status]);
  useEffect(() => {
    if (!modal) return;
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') setModal(null); };
    document.addEventListener('keydown', closeOnEscape);
    return () => document.removeEventListener('keydown', closeOnEscape);
  }, [modal]);
  useEffect(() => {
    if (!jobs.some(isActive)) return;
    let alive = true;
    const poll = async () => {
      try {
        const next = await api.jobs(); if (!alive) return;
        for (const job of next) {
          if (isActive(job) || completeSeen.current.has(job.id)) continue;
          if (job.projectId === projectRef.current.id && !dirtyRef.current) {
            const currentRevision = revision.current;
            const fresh = await api.project(job.projectId); if (!alive) return;
            if (job.projectId !== projectRef.current.id || dirtyRef.current || revision.current !== currentRevision) continue;
            replaceProject(fresh); setProjects(list => [fresh, ...list.filter(p => p.id !== fresh.id)]);
            if (job.status === 'succeeded') {
              setTab(jobTab(job)); if (job.operation?.sceneId) setSelectedScene(Math.max(0, fresh.analysis?.scenes.findIndex(item => item.id === job.operation?.sceneId) ?? 0)); else setSelectedScene(0);
              notify(job.kind === 'analysis' ? '脚本已就绪，可逐镜修改后生成' : `${jobTitle(job)}已完成`);
            } else if (job.status === 'failed') notify(job.error || '任务失败，可以重试', true);
          }
          completeSeen.current.add(job.id);
        }
        if (alive) setJobs(next);
      } catch (error) { if (alive) notify((error as Error).message, true); }
    };
    const timer = setInterval(poll, 900); return () => { alive = false; clearInterval(timer); };
  }, [jobs.some(isActive)]);

  const reference = assets.find(asset => asset.id === project.referenceId);
  const materialAssets = project.assetIds.map(id => {
    const asset = assets.find(asset => asset.id === id); const kind = project.assetRoles?.[id];
    return asset && kind ? { ...asset, kind, ...(kind !== asset.kind ? { alias: `@${labels[kind]}_${id.slice(0, 6)}` } : {}) } : asset;
  }).filter((a): a is Asset => Boolean(a));
  const frameAssets = project.frameIds.map(id => assets.find(asset => asset.id === id)).filter((a): a is Asset => Boolean(a));
  const projectJobs = jobs.filter(job => job.projectId === project.id);
  const activeJob = projectJobs.find(isActive);
  const resultJob = jobs.find(job => job.id === selectedJob && job.projectId === project.id && job.kind === 'generation' && job.result)
    || projectJobs.find(job => job.kind === 'generation' && job.result?.completedAt === project.result?.completedAt && job.result);
  const result = resultJob?.result || project.result;
  const resultProject = resultJob?.snapshot || project;
  const speechActive = Boolean(speechTask && ['queued','running'].includes(speechTask.status));
  const locked = Boolean(busy || activeJob || speechActive || booting || !connected);
  const scenes = project.analysis?.scenes || [];
  const scene = scenes[Math.min(selectedScene, Math.max(0, scenes.length - 1))];
  const voiceRole = voiceRoles.find(role => role.id === project.speech?.roleId);
  const voiceScenes = scenes.filter(item => item.dialogue.trim());
  const speechReady = !project.speech?.enabled || voiceScenes.every(item => {
    const saved = project.voiceovers?.[item.id];
    return saved && saved.text === item.dialogue && saved.roleId === voiceRole?.id && saved.voiceId === voiceRole?.data.voice?.id;
  });
  const generationError = (mode === 'live' ? liveGenerationError(project, reference, limits) : '') || timelineError(project);
  const generationUnavailable = mode !== 'live' || !configured;
  const durationMaximum = limits.maxDuration;
  const imageCount = scenes.filter(item => project.sceneOutputs?.[item.id]?.imageUrl).length;
  const videoCount = scenes.filter(item => project.sceneOutputs?.[item.id]?.videoUrl).length;
  const currentOutput = scene ? project.sceneOutputs?.[scene.id] : undefined;
  const previousOutput = scene ? projectJobs.find(job => job.sceneOutputs?.[scene.id])?.sceneOutputs?.[scene.id] : undefined;
  const sceneOutput = currentOutput || previousOutput;
  const sceneOutputStale = !currentOutput && Boolean(previousOutput);
  const previousResult = projectJobs.find(job => job.result)?.result;
  const analysisAction = '分析脚本与分镜';
  const appendAssets = (next: Asset[]) => { assetsRef.current = [...next, ...assetsRef.current.filter(asset => !next.some(n => n.id === asset.id))]; setAssets(assetsRef.current); };
  const selectUpload = (kind: AssetKind) => {
    uploadKind.current = kind;
    if (!inputRef.current) return;
    inputRef.current.accept = kind === 'reference' ? 'video/mp4,video/quicktime,video/webm,.mov,.avi' : kind === 'audio' ? 'audio/*,.mp3,.wav,.m4a,.webm' : 'image/png,image/jpeg,image/webp';
    inputRef.current.multiple = kind !== 'reference'; inputRef.current.value = ''; inputRef.current.click();
  };
  async function uploadFiles(files: File[], kind: AssetKind) {
    if (!files.length) return;
    setBusy('正在检查并上传素材');
    try {
      const uploaded: Asset[] = [];
      for (const file of files.slice(0, kind === 'reference' ? 1 : 8)) {
        validateMediaFile(kind, file);
        const metadata = kind === 'reference' ? await inspectVideo(file) : kind === 'audio' ? await inspectAudio(file) : {};
        uploaded.push(await api.upload(file, kind, metadata));
      }
      appendAssets(uploaded);
      if (kind === 'reference') {
        const duration = Math.min(durationMaximum, Math.max(4, Math.round(uploaded[0].duration || 12)));
        update({ referenceId: uploaded[0].id, frameIds: [], analysis: undefined, result: undefined, settings: { ...projectRef.current.settings, duration } });
        setTab('reference'); setSelectedJob('');
      } else update({ assetIds: [...new Set([...projectRef.current.assetIds, ...uploaded.map(asset => asset.id)])] });
      await saveNow(); notify(`${labels[kind]}已添加，草稿已保存`);
    } catch (error) { notify((error as Error).message, true); }
    finally { setBusy(''); }
  }
  async function analyze() {
    if(analysisMode !== 'live'){notify('视频分析接口尚未配置，无法分析分镜。',true);return;}
    setBusy('正在提取参考视频关键帧');
    try {
      const p = await saveNow();
      const ref = assetsRef.current.find(asset => asset.id === p.referenceId);
      if (!ref) throw new Error('请先添加参考视频');
      {
        const response = await workspaceFetch(ref.url); if (!response.ok) throw new Error('参考视频读取失败，请重新上传');
        const file = new File([await response.blob()], ref.name, { type: ref.mime });
        const frames = await extractFrames(file, frameSampling);
        const uploaded: Asset[] = [];
        for (const frame of frames) uploaded.push(await api.upload(frame.file, 'frame', { timestamp: frame.time }));
        appendAssets(uploaded); update({ frameIds: uploaded.map(asset => asset.id), analysis: undefined, result: undefined });
      }
      const saved = await saveNow(); const job = await api.analyze(saved.id);
      setJobs(list => [job, ...list]); setSelectedJob(job.id); setMobilePanel('preview');
    } catch (error) { notify((error as Error).message, true); } finally { setBusy(''); }
  }
  async function generate(phase: GenerationPhase = 'images', sceneId?: string) {
    if (generationUnavailable && phase !== 'compose') { notify('生图／生视频接口密钥尚未配置；仍可抽帧和编辑分镜。', true); return; }
    if (generationError) { notify(generationError, true); return; }
    const targets = sceneId ? scenes.filter(item => item.id === sceneId) : scenes;
    if (phase === 'videos' && targets.some(item => !project.sceneOutputs?.[item.id]?.imageUrl)) { notify('请先生成并确认每个目标镜头的分镜图。', true); return; }
    if (phase === 'compose' && videoCount !== scenes.length) { notify('请先完成所有分镜视频，再合成成片。', true); return; }
    if (['compose','all'].includes(phase) && !speechReady) { notify('请先为当前对白生成角色配音。', true); return; }
    setBusy(`正在提交${phaseLabels[phase]}任务`);
    try {
      const saved = await saveNow(); const job = await api.generate(saved.id, { phase, ...(sceneId ? { sceneId } : {}) });
      setJobs(list => [job, ...list]); setSelectedJob(job.id); setTab(phase === 'compose' || phase === 'all' ? 'result' : 'storyboard'); setMobilePanel('preview');
    } catch (error) { notify((error as Error).message, true); } finally { setBusy(''); }
  }
  async function generateSpeech(accepted?:ProjectSpeechReview) {
    if (speechOperation.current || speechTask && ['queued','running'].includes(speechTask.status)) return;
    speechOperation.current = true;
    const ownerScope = workspaceStorageKey('project.speech'), pending = accepted || speechReview;
    let submitted = false, review:ProjectSpeechReview | undefined;
    setBusy(pending?.unknown ? '正在核对原配音提交' : '正在读取角色配音报价');
    try {
      const saved = await saveNow(), signature = JSON.stringify(editable(saved));
      const current = () => speechAlive.current && workspaceStorageKey('project.speech') === ownerScope && projectRef.current.id === saved.id;
      if (!current()) return;
      if (pending?.unknown) {
        if (pending.projectId !== saved.id) throw new Error('请回到原项目核对配音提交');
        const tasks = await workspaceApi.tasks(); if (!current()) return;
        const original = tasks.find(task => !pending.knownTaskIds.includes(task.id) && task.tool === 'speech' && task.metadata?.projectId === saved.id && task.prompt === pending.prompt);
        if (!original) throw new Error('原配音提交尚未确认，请继续核对；不会重新生成。');
        setSpeechTask(original); setSpeechReview(null); return;
      }
      if (accepted && (accepted.projectId !== saved.id || accepted.expectedUpdatedAt !== saved.updatedAt || accepted.signature !== signature)) throw new Error('项目已改变，请重新读取配音报价');
      const knownTaskIds = accepted?.knownTaskIds || (await workspaceApi.tasks()).map(task => task.id);
      if (!current()) return;
      const quote = await workspaceApi.quoteProjectSpeech(saved.id, { language: 'Chinese', expectedUpdatedAt: saved.updatedAt });
      if (!current() || JSON.stringify(editable(projectRef.current)) !== signature) return;
      if (!validCreativeQuote(quote)) throw new Error('配音报价无法确认，尚未提交声音服务');
      review = {projectId:saved.id,expectedUpdatedAt:saved.updatedAt,signature,prompt:saved.analysis?.scenes.filter(scene => scene.dialogue.trim()).map(scene => scene.dialogue).join('\n') || '',knownTaskIds,quote};
      if (!accepted || accepted.quote.fingerprint !== quote.fingerprint || accepted.quote.credits !== quote.credits || quote.chargeable && !quote.sufficientBalance) { setSpeechReview(review); return; }
      submitted = true;
      const task = await workspaceApi.projectSpeech(saved.id, { language: 'Chinese', quoteFingerprint: quote.fingerprint, expectedUpdatedAt: saved.updatedAt });
      if (!current()) return;
      if (!task.id || task.tool !== 'speech' || task.metadata?.projectId !== saved.id) throw new Error('配音回执无法确认，请核对原提交');
      setSpeechTask(task); setSpeechReview(null);
    } catch (error) {
      if (!speechAlive.current || workspaceStorageKey('project.speech') !== ownerScope) return;
      const status = (error as {status?:number}).status;
      if (submitted && review && (!Number.isInteger(status) || Number(status) >= 500)) {
        setSpeechReview({...review,unknown:true}); notify('原配音提交结果尚未确认，请核对原提交，不会自动重发。', true);
      } else { if (!pending?.unknown) setSpeechReview(null); notify((error as Error).message, true); }
    } finally { speechOperation.current = false; if (speechAlive.current && workspaceStorageKey('project.speech') === ownerScope) setBusy(''); }
  }
  function selectRole(role: WorkspaceRecord, references: Asset[]) {
    const assetIds = [...new Set([...project.assetIds, ...references.map(asset => asset.id)])];
    if (assetIds.length > 18) { notify('角色带入后超过 18 个素材，请先移除部分素材。', true); return; }
    const audio = assetIds.map(id => assets.find(asset => asset.id === id)).filter(asset => asset?.mime.startsWith('audio/'));
    if (audio.length > 3 || audio.reduce((sum, asset) => sum + (asset?.duration || 0), 0) > 15) { notify('每镜参考音频最多 3 个、累计 15 秒；请移除长录音，角色配音可单独生成。', true); return; }
    const assetRoles = { ...project.assetRoles };
    for (const asset of references) assetRoles[asset.id] = asset.mime.startsWith('audio/') ? 'audio' : 'person';
    if (role.data.voice?.id) setVoiceRoles(list => [role, ...list.filter(item => item.id !== role.id)]);
    update({ assetIds, assetRoles, roleIds: [...new Set([...(project.roleIds || []), role.id])] });
    notify(`已带入「${role.title}」的 ${references.length} 个参考素材。`);
  }
  async function cancelJob(job: Job) {
    if (transitioning.current) return;
    transitioning.current = true; setBusy('正在取消任务');
    try { const next = await api.cancel(job.id); const fresh = await api.project(job.projectId); if (fresh.id === projectRef.current.id) replaceProject(fresh); setJobs(list => list.map(j => j.id === next.id ? next : j)); notify('任务已取消，素材和草稿已保留'); } catch (error) { notify((error as Error).message, true); }
    finally { transitioning.current = false; setBusy(''); }
  }
  async function retryJob(job: Job) {
    if (transitioning.current) return;
    transitioning.current = true; setBusy('正在重试任务');
    try { await saveNow(); const next = await api.retry(job.id); setJobs(list => [next, ...list]); setSelectedJob(next.id); if (next.projectId !== projectRef.current.id) replaceProject(await api.project(next.projectId)); setTab(jobTab(next)); notify('已按原任务快照重新提交'); } catch (error) { notify((error as Error).message, true); }
    finally { transitioning.current = false; setBusy(''); }
  }
  async function resumeJob(job: Job) {
    if (transitioning.current) return;
    transitioning.current = true; setBusy('正在恢复原任务');
    try {
      await saveNow(); const next = await api.resume(job.id);
      setJobs(list => list.map(item => item.id === next.id ? next : item)); setSelectedJob(next.id);
      replaceProject(await api.project(next.projectId)); setTab(jobTab(next)); setMobilePanel('preview');
      notify(next.resumeFeeNotice || '继续查询已提交任务；尚未提交的步骤仍会调用收费接口');
    } catch (error) { notify((error as Error).message, true); }
    finally { transitioning.current = false; setBusy(''); }
  }
  async function openProject(p: Project) {
    if (transitioning.current) return;
    transitioning.current = true; setBusy('正在切换项目');
    try { await saveNow(); const fresh = await api.project(p.id); replaceProject(fresh); setTab(fresh.result ? 'result' : fresh.analysis ? 'storyboard' : 'reference'); setSelectedJob(''); setModal(null); setMobilePanel('editor'); } catch (error) { notify((error as Error).message, true); }
    finally { transitioning.current = false; setBusy(''); }
  }
  async function newProject() {
    if (transitioning.current) return;
    transitioning.current = true; setBusy('正在创建草稿');
    try { await saveNow(); const fresh = await api.create({ title: '未命名复刻项目' }); replaceProject(fresh); setProjects(list => [fresh, ...list]); setTab('reference'); setSelectedJob(''); setModal(null); setMobilePanel('editor'); } catch (error) { notify((error as Error).message, true); }
    finally { transitioning.current = false; setBusy(''); }
  }
  async function openSoftwarePage(path: '/' | '/tools') {
    if (transitioning.current) return;
    transitioning.current = true;
    try { await saveNow(); location.assign(path); }
    catch (error) { transitioning.current = false; notify(`草稿尚未保存，暂未离开工作台：${(error as Error).message}`, true); }
  }
  function commitScenes(next: Scene[], index = selectedScene) {
    if (!project.analysis || !next.length) return;
    const referenceDuration = reference?.duration || project.settings.duration;
    const normalized = next.map(item => ({ ...item, ...sourceRange(scenes.find(old => old.id === item.id) || item, project.settings.duration, referenceDuration), ...(item.sourceStart !== undefined ? { sourceStart: item.sourceStart } : {}), ...(item.sourceEnd !== undefined ? { sourceEnd: item.sourceEnd } : {}) }));
    update({ analysis: { ...project.analysis, scenes: continuousScenes(normalized, project.settings.duration) } });
    setSelectedScene(Math.max(0, Math.min(index, next.length - 1)));
  }
  function editScene(patch: Partial<Scene>) {
    if (!project.analysis || !scene) return;
    update({ analysis: { ...project.analysis, scenes: scenes.map(item => item.id === scene.id ? { ...item, ...sourceRange(item, project.settings.duration, reference?.duration || project.settings.duration), ...patch } : item) } });
  }
  function sceneDuration(duration: number) {
    if (!scene || !Number.isFinite(duration) || duration < 0.1) return;
    if (scenes.length === 1) { notify('仅有一个分镜时，其时长与目标成片一致。', true); return; }
    const maximum = project.settings.duration - (scenes.length - 1) * 0.1;
    const wanted = Math.min(maximum, Math.max(0.1, duration));
    const remainder = scenes.reduce((sum, item) => sum + (item.id === scene.id ? 0 : item.end - item.start), 0);
    let cursor = 0;
    const next = scenes.map((item, index) => {
      const length = item.id === scene.id ? wanted : (project.settings.duration - wanted) * (item.end - item.start) / remainder;
      const end = index === scenes.length - 1 ? project.settings.duration : roundTime(cursor + length);
      const value = { ...item, start: cursor, end }; cursor = end; return value;
    });
    commitScenes(next); notify('已调整本镜时长，其余镜头按原比例分配剩余时长');
  }
  function organizeScene(action: 'add' | 'delete' | 'split' | 'merge' | 'up' | 'down') {
    if (!scene || !project.analysis) return;
    const index = scenes.findIndex(item => item.id === scene.id);
    const next = [...scenes];
    if (['add','split'].includes(action) && scenes.length >= limits.maxScenes) { notify(`最多 ${limits.maxScenes} 个镜头`, true); return; }
    if (action === 'add') {
      const { sourceStart, sourceEnd } = sourceRange(scene, project.settings.duration, reference?.duration || project.settings.duration);
      next.splice(index + 1, 0, { id: crypto.randomUUID(), start: 0, end: project.settings.duration / (scenes.length + 1), sourceStart, sourceEnd, title: '新增镜头', description: '', dialogue: '', camera: '', replacementPrompt: '', frameId: scene.frameId, shotSize: '', action: '', expression: '', props: '', sound: '', marketingRole: '', assetIds: scene.assetIds ? [...scene.assetIds] : undefined });
      commitScenes(next, index + 1);
    } else if (action === 'delete') {
      if (scenes.length < 2) { notify('至少保留一个镜头', true); return; }
      next.splice(index, 1); commitScenes(next, Math.min(index, next.length - 1));
    } else if (action === 'split') {
      if (scene.end - scene.start < 0.2) { notify('镜头太短，无法继续拆分', true); return; }
      const middle = roundTime((scene.start + scene.end) / 2);
      const { sourceStart, sourceEnd } = sourceRange(scene, project.settings.duration, reference?.duration || project.settings.duration);
      const sourceMiddle = roundTime((sourceStart + sourceEnd) / 2);
      next.splice(index, 1, { ...scene, end: middle, sourceEnd: sourceMiddle, title: `${scene.title} · 前半` }, { ...scene, id: crypto.randomUUID(), start: middle, sourceStart: sourceMiddle, sourceEnd, title: `${scene.title} · 后半` });
      commitScenes(next, index);
    } else if (action === 'merge') {
      const following = next[index + 1]; if (!following) return;
      const joined: Scene = { ...scene, end: following.end, sourceStart: Math.min(sourceRange(scene, project.settings.duration, reference?.duration || project.settings.duration).sourceStart, sourceRange(following, project.settings.duration, reference?.duration || project.settings.duration).sourceStart), sourceEnd: Math.max(sourceRange(scene, project.settings.duration, reference?.duration || project.settings.duration).sourceEnd, sourceRange(following, project.settings.duration, reference?.duration || project.settings.duration).sourceEnd), title: `${scene.title} / ${following.title}`, assetIds: scene.assetIds === undefined || following.assetIds === undefined ? undefined : [...new Set([...scene.assetIds, ...following.assetIds])] };
      for (const field of ['description','dialogue','camera','replacementPrompt','shotSize','action','expression','props','sound','marketingRole'] as const) joined[field] = [scene[field], following[field]].filter(Boolean).join('；');
      next.splice(index, 2, joined); commitScenes(next, index);
    } else {
      const destination = index + (action === 'up' ? -1 : 1);
      if (destination < 0 || destination >= next.length) return;
      [next[index], next[destination]] = [next[destination], next[index]]; commitScenes(next, destination);
    }
  }
  function removeMaterial(assetId: string) {
    const assetRoles = { ...project.assetRoles }; delete assetRoles[assetId];
    update({ assetIds: project.assetIds.filter(id => id !== assetId), assetRoles, ...(project.analysis ? { analysis: { ...project.analysis, scenes: scenes.map(item => item.assetIds ? { ...item, assetIds: item.assetIds.filter(id => id !== assetId) } : item) } } : {}) });
  }
  function editSettings(patch: Partial<VideoSettings>) {
    const durationChanged = patch.duration !== undefined && patch.duration !== project.settings.duration;
    update({ settings: { ...project.settings, ...patch }, ...(durationChanged && project.analysis ? { analysis: { ...project.analysis, targetDuration: patch.duration!, scenes: continuousScenes(scenes.map(item => ({ ...item, ...sourceRange(item, project.settings.duration, reference?.duration || project.settings.duration) })), patch.duration!) } } : {}) });
    if (durationChanged && project.analysis) notify('目标时长已更新，分镜按原比例连续分配；来源时间保留');
  }
  function exportProject(p = project) {
    const exportMode = p === resultProject && result ? result.mode : mode;
    const exportAnalysisMode = p.analysis?.mode || analysisMode;
    const selected = assets.filter(asset => [p.referenceId, ...p.assetIds, ...p.frameIds].includes(asset.id));
    downloadJson(`${p.title || '复刻任务'}-配置.json`, { version: 1, exportedAt: now(), mode: exportMode, analysisMode: exportAnalysisMode, generationMode: exportMode, project: p, assets: selected, prompt: buildPrompt(p, selected), note: '脚本、生成结果及模式以本次任务记录为准。媒体 URL 指向本机，迁移时需一并复制 .data。' }); notify('任务配置已导出');
  }
  const materialIcon = { product: Package, person: UserRound, background: ImagePlus, audio: AudioLines };

  return <div className="app-shell">
    <input ref={inputRef} type="file" hidden onChange={event => { const files = Array.from(event.target.files || []); void uploadFiles(files, uploadKind.current); }} />
    <aside className="rail">
      <button className="brand-symbol" aria-label="返回软件首页" title="返回软件首页" onClick={() => void openSoftwarePage('/')}><Layers3 size={25} /></button>
      <nav aria-label="主要导航">
        <button className="rail-button active" aria-label="深度复刻工作台" title="深度复刻工作台" onClick={() => { setTab('reference'); setMobilePanel('editor'); }}><ScanLine size={22}/><span>复刻</span></button>
        <button className="rail-button" aria-label="本地素材库" title="本地素材库" onClick={() => setModal('assets')}><FolderOpen size={21}/><span>素材</span></button>
        <button className="rail-button" aria-label="项目草稿" title="项目草稿" onClick={() => setModal('projects')}><Clapperboard size={21}/><span>项目</span></button>
        <button className="rail-button" aria-label="全部创作工具" title="全部创作工具" onClick={() => void openSoftwarePage('/tools')}><Sparkles size={21}/><span>工具</span></button>
      </nav>
      <div className="rail-bottom"><button className="rail-button" aria-label="使用说明和模型接口状态" title="使用说明和模型接口状态" onClick={() => setModal('help')}><CircleHelp size={21}/></button><div className="avatar">本</div></div>
    </aside>
    <div className="main-shell">
      <header className="topbar">
        <div className="identity"><span className="wordmark">云枢视频<span>YUNSHU</span></span><div className="header-divider"/><div className="breadcrumb"><button aria-label="返回完整创作首页" onClick={() => void openSoftwarePage('/')}>创作空间</button><ChevronRight size={13}/> <strong>深度复刻</strong></div></div>
        <div className="header-actions"><span className={`mode-badge ${mode}`}><span className="status-dot"/>{mode === 'live' && configured ? '生成接口已配置' : '生成接口未配置'}{analysisMode === 'live' ? ' · 模型分析' : ' · 分析接口未配置'}</span><button className="button secondary compact" aria-label="我的项目" onClick={() => setModal('projects')}><FolderOpen size={15}/><span>我的项目</span></button><button className="button dark compact" aria-label="新建草稿" disabled={locked} onClick={newProject}><Plus size={15}/><span>新建草稿</span></button></div>
      </header>
      <main>
        <div className="page-heading">
          <div><div className="eyebrow">VIDEO TO VIDEO WORKSPACE</div><h1>深度复刻 <span className="beta">本地版</span></h1><p>保留参考片的创意，换成你的商品、人物与场景。</p></div>
        </div>
        {!connected && <div className="connection-error">本地服务未连接。请启动工作台后刷新页面。<button onClick={() => location.reload()}>重新连接</button></div>}
        <div className="project-strip">
          <div className="project-name"><Clapperboard size={17}/><input aria-label="项目名称" value={project.title} maxLength={120} disabled={locked} onChange={e => update({ title: e.target.value })}/><span className={`save-indicator ${saving}`}>{saving === 'saving' ? <LoaderCircle size={12} className="spin"/> : saving === 'saved' ? <Check size={12}/> : null}{saving === 'saved' ? (project.id ? '已保存到本机' : '本地草稿') : saving === 'pending' ? '待保存' : saving === 'saving' ? '保存中' : '保存失败'}</span>{saving === 'error' && <button className="text-button" onClick={() => void saveNow().catch(e => notify(e.message, true))}>重试</button>}</div>
          <div className="workflow" aria-label="复刻流程">{(['reference','storyboard','result'] as Tab[]).map((value, index) => <button key={value} className={tab === value ? 'current' : ''} onClick={() => { setTab(value); setMobilePanel('preview'); }}><span className={index === 0 && reference || index === 1 && scenes.length || index === 2 && result ? 'step-number done' : 'step-number'}>{index === 0 && reference || index === 1 && scenes.length || index === 2 && result ? <Check size={11}/> : index + 1}</span><span>{['参考素材','脚本分镜','生成结果'][index]}</span>{index < 2 && <ChevronRight className="step-arrow" size={14}/>}</button>)}</div>
        </div>
        <div className="mobile-tabs">{([['editor','素材与参数'],['preview','预览与分镜'],['queue','任务记录']] as const).map(([key,label]) => <button key={key} className={mobilePanel === key ? 'active' : ''} onClick={() => setMobilePanel(key)}>{label}</button>)}</div>
        <div className="workbench">
          <section className={`editor-panel panel ${mobilePanel === 'editor' ? 'mobile-active' : ''}`} aria-label="素材与复刻设置">
            <div className="panel-heading"><h2><span className="section-number">01</span>创作输入</h2><span className="muted tiny">{mode === 'live' ? '本机保存，生成时上传至模型服务' : '素材仅存储在本机'}</span></div>
            <div className="editor-content">
              <div className="field-heading"><label>参考视频 <span className="required">*</span></label><span>MP4 / MOV / WebM · ≤100 MB</span></div>
              {reference ? <div className="reference-card"><div className="reference-thumb"><video src={reference.url} muted preload="metadata"/><span><Film size={14}/></span></div><div className="reference-details"><strong title={reference.name}>{reference.name}</strong><span>{formatDuration(reference.duration || 0)} · {formatBytes(reference.size)}</span><span>{reference.width || '—'} × {reference.height || '—'}</span></div><button className="icon-button" aria-label="替换参考视频" title="替换参考视频" disabled={locked} onClick={() => selectUpload('reference')}><RotateCcw size={15}/></button><button className="icon-button" aria-label="移除参考视频" title="移除参考视频" disabled={locked} onClick={() => { update({ referenceId: undefined, frameIds: [], analysis: undefined, result: undefined }); setTab('reference'); }}><X size={15}/></button></div> : <button disabled={locked} className={`video-dropzone ${dragging ? 'dragging' : ''}`} onClick={() => selectUpload('reference')} onDragOver={e => { e.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={e => { e.preventDefault(); setDragging(false); if (!locked) void uploadFiles(Array.from(e.dataTransfer.files), 'reference'); }}><div className="upload-glyph"><Upload size={22}/></div><strong>点击上传或拖入参考视频</strong><span>推荐 4–60 秒，清晰的原始视频效果更好</span></button>}
              <div className="field-heading material-heading"><label>替换素材</label><span>可选 · 每类支持多张</span></div>
              <RoleSelector assets={assets} selectedRoleIds={project.roleIds} disabled={locked} includeAudio={false} onSelect={selectRole}/>
              <div className="material-grid">{(['product','person','background','audio'] as const).map(kind => { const Icon = materialIcon[kind]; const count = materialAssets.filter(a => a.kind === kind).length; return <button key={kind} disabled={locked} className={count ? 'material-picker filled' : 'material-picker'} onClick={() => selectUpload(kind)}><Icon size={19}/><span>{labels[kind]}</span>{count ? <span className="material-count">{count}</span> : <Plus size={12}/>}</button>; })}</div>
              {materialAssets.length > 0 && <div className="selected-materials">{materialAssets.map((asset, i) => <div className="material-row" key={asset.id}>{asset.kind === 'audio' ? <AudioLines size={20}/> : <img src={asset.url} alt={asset.name}/>}<div><strong>{assetAlias(asset, assets)}</strong><span title={asset.name}>{asset.name}</span></div><button disabled={locked} className="icon-button" aria-label={`移除${asset.name}`} onClick={() => removeMaterial(asset.id)}><X size={13}/></button></div>)}</div>}
              <div className="field-heading instruction-heading"><label htmlFor="instruction">复刻说明</label><span>{project.instruction.length} / 4000</span></div>
              <textarea id="instruction" className="instruction" placeholder="描述你想保留什么、替换什么，例如：将商品替换为 @商品1，保留镜头节奏与人物动作，背景换成暖色客厅。" value={project.instruction} maxLength={4000} disabled={locked} onChange={e => update({ instruction: e.target.value })}/>
              {materialAssets.length > 0 && <div className="mention-bar"><span>引用素材</span>{materialAssets.map(asset => <button key={asset.id} disabled={locked} onClick={() => update({ instruction: `${project.instruction}${project.instruction && !project.instruction.endsWith(' ') ? ' ' : ''}${assetAlias(asset, assets)} ` })}>{assetAlias(asset, assets)}</button>)}</div>}
              <div className="options-grid">{([['preserveCamera','保留镜头语言'],['preserveMotion','保留动作节奏'],['preserveDialogue','保留对白内容'],['removeText','去除原片文字']] as const).map(([key,label]) => <label key={key} className="check-label"><input type="checkbox" checked={project.options[key]} disabled={locked} onChange={e => update({ options: { ...project.options, [key]: e.target.checked } })}/>{label}</label>)}</div>
              <section className="project-speech" aria-label="角色配音设置"><div className="field-heading"><label>角色配音</label><a href="/assets#character">管理角色音色</a></div><select aria-label="配音角色" disabled={locked} value={project.speech?.enabled ? project.speech.roleId : ''} onChange={event => update({ speech: { enabled: !!event.target.value, roleId: event.target.value, replaceAudio: project.speech?.replaceAudio ?? true }, ...(event.target.value ? { settings: { ...project.settings, audio: true } } : {}) })}><option value="">使用视频模型生成的声音</option>{voiceRoles.map(role => <option key={role.id} value={role.id}>{role.title}</option>)}</select>{project.speech?.enabled && <><label className="check-label"><input type="checkbox" checked={project.speech.replaceAudio} disabled={locked} onChange={event => update({ speech: { ...project.speech!, replaceAudio: event.target.checked } })}/>替换原音轨</label><p>按各镜对白生成配音，再合入成片。不勾选替换时，原声音降为背景声。人物口型需要另外核对。</p>{speechActive ? <div role="status"><progress max={100} value={speechTask!.progress??undefined}/><span>{speechTask!.stage}</span><button className="text-button" onClick={() => void workspaceApi.cancel(speechTask!.id).then(setSpeechTask).catch(error => notify(error.message, true))}>取消配音</button></div> : <button className="button secondary full" disabled={locked || !voiceRole || !voiceScenes.length || !project.settings.audio} onClick={() => void generateSpeech()}><AudioLines size={15}/>{speechReady ? '重新检查并生成配音' : '生成各镜角色配音'}</button>}{speechReview&&speechReview.projectId===project.id&&<div className="aw-registration-review" role="group" aria-label="确认项目配音费用"><strong>确认各镜角色配音</strong><CreativeQuoteDetails quote={speechReview.quote}/>{speechReview.quote.chargeable&&!speechReview.quote.sufficientBalance&&<p role="alert">可用积分不足，尚未提交配音。</p>}{speechReview.unknown?<button className="button secondary" disabled={locked} onClick={()=>void generateSpeech(speechReview)}>核对原配音提交</button>:<><button className="button secondary" disabled={locked} onClick={()=>setSpeechReview(null)}>取消配音报价</button><button className="button primary" disabled={locked||speechReview.quote.chargeable&&!speechReview.quote.sufficientBalance} onClick={()=>void generateSpeech(speechReview)}>确认配音费用并开始</button></>}</div>}</>}</section>
              <div className="settings-heading"><Settings2 size={15}/><h3>生成设置</h3><span>{mode === 'live' ? '真实生成适配器' : '生成接口不可用'}</span></div>
              <div className="model-card"><div><span>视频模型</span><strong>{['minimax-h3', 'MiniMax-H3'].includes(project.settings.videoModel) ? 'MiniMax-H3' : project.settings.videoModel}</strong></div><div><span>生图模型{mode === 'live' ? ` · ${imageProvider === 'poryf' ? 'Poryf' : 'ToAPIs'}` : ''}</span><strong>{['image-2', 'gpt-image-2'].includes(project.settings.imageModel) ? 'gpt-image-2' : project.settings.imageModel}</strong></div><span className="outline-tag">{mode === 'live' && configured ? '接口已配置' : '接口未配置'}</span></div>
              <div className="settings-grid"><label>画面比例<select aria-label="画面比例" disabled={locked} value={project.settings.ratio} onChange={e => editSettings({ ratio: e.target.value as VideoSettings['ratio'] })}>{['9:16','16:9','1:1','3:4','4:3','21:9'].map(value => <option key={value}>{value}</option>)}</select></label><label>分辨率<select aria-label="分辨率" disabled={locked} value={project.settings.resolution} onChange={e => editSettings({ resolution: e.target.value as VideoSettings['resolution'] })}>{(mode === 'live' ? ['768P','480p','1080p','2K','720p'] : ['768P','480p','720p','1080p','2K']).map(value => <option key={value} value={value} disabled={mode === 'live' && value === '720p'}>{mode === 'live' && value === '720p' ? `${value}（旧参数，请切换）` : value}</option>)}</select></label><label>目标时长<div className="number-wrap"><input aria-label="目标时长" type="number" min={4} max={durationMaximum} value={durationInput} disabled={locked} onChange={e => { setDurationInput(e.target.value); const value = Number(e.target.value); if (value >= 4 && value <= durationMaximum) editSettings({ duration: value }); }} onBlur={() => { const value = Number(durationInput); if (value < 4 || value > durationMaximum || !Number.isFinite(value)) { setDurationInput(String(project.settings.duration)); notify(`目标时长需在 4–${durationMaximum} 秒之间`, true); } }}/><span>秒</span></div></label><label>声音<select aria-label="声音设置" disabled={locked} value={project.settings.audio ? 'on' : 'off'} onChange={e => editSettings({ audio: e.target.value === 'on' })}><option value="on">生成声音</option><option value="off">无声视频</option></select></label></div>
              <div className="mode-notice"><Sparkles size={15}/><p>{configured ? '请确认模型分析后的分镜。每次生成或重试会调用收费接口；取消仅停止本地等待，远端任务可能继续。' : '生成接口尚未配置，请完成配置后再生成。'}{analysisMode !== 'live' && ' 视频分析接口尚未配置，无法生成导演稿或分镜。'}</p></div>
              <p className="tiny muted staged-limits">成片 4–{limits.maxDuration} 秒 · 参考片 ≤{limits.maxReferenceDuration} 秒 · 分镜 ≤{limits.maxScenes} 个 · 单镜最长 {limits.maxSceneDuration} 秒</p>
            </div>
            <div className="editor-footer">
              {activeJob ? <><button className="button primary full" disabled><LoaderCircle size={17} className="spin"/>{activeJob.stage}</button><button className="text-button cancel-link" onClick={() => void cancelJob(activeJob)}>取消当前任务</button></> : <>
                <label className="sampling-control">抽帧方式<select aria-label="抽帧方式" value={frameSampling} disabled={locked} onChange={event => { setFrameSampling(event.target.value === 'per-second' ? 'per-second' : 6); if (frameAssets.length) notify('点击重新提取，将按所选方式保存新的关键帧'); }}><option value="6">均匀抽取 6 帧</option><option value="per-second">每秒抽取 1 帧</option></select></label>
                <button className={`button ${scenes.length ? 'secondary' : 'primary'} full`} disabled={locked || !reference || analysisMode !== 'live'} onClick={analyze}>{busy ? <LoaderCircle size={17} className="spin"/> : <ScanLine size={17}/>} {busy || (scenes.length ? '重新提取关键帧与分镜' : analysisAction)}</button>
                {scenes.length > 0 && <div className="generation-phases">
                  <button className="button primary full" disabled={locked || generationUnavailable || Boolean(generationError)} onClick={() => void generate('images')}><ImagePlus size={15}/>生成分镜图 <span>{imageCount}/{scenes.length}</span></button>
                  <button className="button secondary full" disabled={locked || generationUnavailable || Boolean(generationError) || imageCount !== scenes.length} onClick={() => void generate('videos')}><Film size={15}/>生成分镜视频 <span>{videoCount}/{scenes.length}</span></button>
                  <button className="button secondary full" disabled={locked || Boolean(generationError) || videoCount !== scenes.length || !speechReady} onClick={() => void generate('compose')}><Clapperboard size={15}/>合成成片</button>
                </div>}
                <span>{!scenes.length ? analysisMode === 'live' ? '分析后可逐镜编辑并分阶段生成' : '分析接口尚未配置' : generationError || (generationUnavailable ? '模型密钥未配置，仍可整理分镜；已有视频可本地合成' : '先检查替换后的分镜图，再生成分镜视频与成片')}</span>
              </>}
            </div>
          </section>
          <section className={`preview-panel panel ${mobilePanel === 'preview' ? 'mobile-active' : ''}`} aria-label="视频与脚本预览">
            <div className="preview-tabs" role="tablist">{([['reference','参考视频'],['storyboard','脚本与分镜'],['result','生成结果']] as const).map(([value,label]) => <button role="tab" aria-selected={tab === value} key={value} className={tab === value ? 'active' : ''} onClick={() => setTab(value)}>{label}{value === 'storyboard' && scenes.length > 0 && <span>{scenes.length}</span>}{value === 'result' && result && <span className="dot"/>}</button>)}<button className="icon-button preview-help" aria-label="查看流程帮助" onClick={() => setModal('help')}><CircleHelp size={17}/></button></div>
            <div className="preview-content">
              {activeJob && <div className="active-progress"><div><LoaderCircle size={16} className="spin"/><strong>{activeJob.stage}</strong><span>{activeJob.progress}%</span></div><div className="progress-track"><div style={{ width: `${activeJob.progress}%` }}/></div><p>{activeJob.kind === 'analysis' ? '正在分析视频脚本与镜头。' : '正在调用生图／生视频接口，完成后保存模型返回的成片。'}</p></div>}
              {tab === 'reference' && (reference ? <><div className="video-stage"><video key={reference.id} controls preload="metadata" src={reference.url} aria-label="参考视频预览"/><span className="video-label">原始参考视频</span></div><div className="video-meta"><div><Film size={14}/><span title={reference.name}>{reference.name}</span></div><span>{formatDuration(reference.duration || 0)} · {reference.width} × {reference.height}</span></div>{frameAssets.length ? <div className="frame-section"><div className="field-heading"><label>提取的关键帧</label><span>{frameAssets.length} 帧 · 来自原视频</span></div><div className="frame-strip">{frameAssets.map((frame,index) => <button key={frame.id} onClick={() => { if (scenes.length) { setSelectedScene(Math.min(index, scenes.length - 1)); setTab('storyboard'); } else notify('关键帧已保存，完成分析后可编辑对应分镜'); }}><img src={frame.url} alt={`参考视频关键帧 ${index + 1}`}/><span>{frame.timestamp === undefined ? String(index + 1).padStart(2,'0') : `${frame.timestamp.toFixed(2)}s`}</span></button>)}</div></div> : <div className="preview-hint"><ScanLine size={18}/><p>点击左侧「{analysisAction}」，提取关键帧并进入脚本编辑。</p></div>}</> : <EmptyState kind="reference"/>) }
              {tab === 'storyboard' && (scene ? <StoryboardEditor project={project} scene={scene} scenes={scenes} assets={assets} materials={materialAssets} frames={frameAssets} reference={reference} selected={selectedScene} locked={locked} unavailable={generationUnavailable} error={generationError} output={sceneOutput} outputStale={sceneOutputStale} onSelect={setSelectedScene} onEdit={editScene} onSummary={summary => update({ analysis: { ...project.analysis!, summary } })} onOrganize={organizeScene} onDuration={sceneDuration} onGenerate={(phase, id) => void generate(phase, id)} onAnalyze={analyze}/> : <EmptyState kind="storyboard"/>) }
              {staleNotice && <div className="validation-message" role="status">{staleNotice}</div>}
              {tab === 'result' && (result ? <><div className="result-banner"><CheckCircle2 size={18}/><div><strong>{'复刻视频已生成'}</strong><p>{result.label}</p></div><span className="small-tag">{'生成结果'}</span></div><div className="video-stage result-stage"><video key={result.completedAt} controls preload="metadata" src={result.videoUrl} aria-label="生成结果预览"/><span className="video-label">{'复刻成片'}</span></div><div className="result-actions"><a className="button primary" href={`${result.videoUrl}${result.videoUrl.includes('?') ? '&' : '?'}download=1`} download><Download size={15}/>{'下载成片'}</a><button className="button secondary" onClick={() => exportProject(resultProject)}><ArrowDownToLine size={15}/>导出任务配置</button></div><div className="result-details"><h3>本次提交参数 <span>输出取决于模型适配器</span></h3><div><span>{resultProject.settings.videoModel}</span><span>{resultProject.settings.ratio}</span><span>{resultProject.settings.resolution}</span><span>{resultProject.settings.duration} 秒</span><span>{resultProject.settings.audio ? '有声' : '无声'}</span></div></div><details className="prompt-details"><summary>查看提交给模型的完整提示词<ChevronDown size={14}/></summary><pre>{result.prompt || buildPrompt(resultProject, assets)}</pre><button className="text-button" onClick={async () => { try { await copyBrowserText(result.prompt || buildPrompt(resultProject, assets)); notify('提示词已复制'); } catch { notify('无法访问剪贴板，请导出任务配置', true); } }}><Copy size={13}/>复制提示词</button></details></> : scenes.length ? <div className="staged-result-empty"><Clapperboard size={30}/><h2>{previousResult ? '旧成片已过期' : '分镜就绪后合成成片'}</h2><p>{previousResult ? '当前草稿已修改。旧成片可从任务记录回看；请重新生成受影响的分镜。' : '依次完成分镜图与分镜视频，再点击左侧「合成成片」。'}</p><div className="stage-counters"><span>分镜图 {imageCount}/{scenes.length}</span><span>分镜视频 {videoCount}/{scenes.length}</span></div><button className="button secondary" onClick={() => setTab('storyboard')}>查看分镜工作区<ArrowRight size={14}/></button></div> : <EmptyState kind="result"/>) }
            </div>
            <div className="preview-footer"><span><span className="status-dot"/>本地工作空间</span><button className="text-button" onClick={() => exportProject()}><ArrowDownToLine size={13}/>导出当前草稿</button></div>
          </section>
          <aside className={`queue-panel panel ${mobilePanel === 'queue' ? 'mobile-active' : ''}`} aria-label="任务记录">
            <div className="panel-heading"><h2>任务记录 <span className="count-badge">{projectJobs.length}</span></h2><Clock3 size={16}/></div>
            <div className="queue-body">{projectJobs.length === 0 ? <div className="queue-empty"><div><Layers3 size={25}/></div><strong>你的创作从这里开始</strong><p>分析和生成任务将记录在这里，支持取消、重试与结果回看。</p><span>{'分镜分析与成片生成分别使用各自配置的接口'}</span></div> : projectJobs.map(job => <div key={job.id} className={`job-card ${job.id === selectedJob ? 'selected' : ''}`}><button className="job-select" onClick={() => { setSelectedJob(job.id); setTab(jobTab(job)); if (job.operation?.sceneId) setSelectedScene(Math.max(0, scenes.findIndex(item => item.id === job.operation?.sceneId))); setMobilePanel('preview'); }}><span className={`job-icon ${job.status}`}>{isActive(job) ? <LoaderCircle size={16} className="spin"/> : job.status === 'succeeded' ? <Check size={17}/> : job.status === 'failed' ? <X size={16}/> : <Film size={16}/>}</span><div><strong>{jobTitle(job)}</strong><span>{timeLabel(job.createdAt)} · {job.snapshot.settings.duration} 秒 · {job.snapshot.settings.resolution}</span></div></button><div className="job-status-line"><span className={`job-status ${job.status}`}>{jobLabels[job.status]}</span><span className="tiny muted">{job.operation?.phase === 'compose' ? '本地合成' : '模型任务'}</span></div>{isActive(job) && <><div className="progress-track"><div style={{ width: `${job.progress}%` }}/></div><div className="job-progress-label"><span>{job.stage}</span><span>{job.progress}%</span></div><button className="text-button" onClick={() => void cancelJob(job)}>取消任务</button></>}{job.error && <p className="job-error">{job.error}</p>}{canResumeJob(job) && <><button className="button secondary compact full" disabled={locked} onClick={() => void resumeJob(job)}><RotateCcw size={13}/>继续原任务</button><p className="tiny muted">复用已提交任务；尚未提交步骤仍会收费</p></>}{['failed','cancelled'].includes(job.status) && <button className="button secondary compact full" disabled={locked} onClick={() => void retryJob(job)}><RotateCcw size={13}/>按原快照重试</button>}{job.status === 'succeeded' && job.kind === 'generation' && <button className="text-button" onClick={() => { setSelectedJob(job.id); setTab(jobTab(job)); if (job.operation?.sceneId) setSelectedScene(Math.max(0, scenes.findIndex(item => item.id === job.operation?.sceneId))); setMobilePanel('preview'); }}>查看阶段结果<ArrowRight size={12}/></button>}<details className="job-events"><summary>任务详情<ChevronDown size={12}/></summary>{job.events.map((event,index) => <div key={index}><span>{timeLabel(event.time)}</span><p>{event.message}</p></div>)}</details></div>)}</div>
            <div className="queue-note"><span className="status-dot"/><div><strong>草稿与任务自动保存</strong><p>刷新页面也能继续创作</p></div></div>
          </aside>
        </div>
        <footer className="page-footer"><span>云枢视频 · 把灵感变成自己的作品</span><button onClick={() => setModal('help')}>查看流程说明<ArrowRight size={12}/></button></footer>
      </main>
    </div>
    {toast && <div className={`toast ${toast.error ? 'error' : ''}`} role={toast.error ? 'alert' : 'status'}>{toast.error ? <CircleHelp size={17}/> : <CheckCircle2 size={17}/>}<span>{toast.message}</span><button className="icon-button" aria-label="关闭提示" onClick={() => setToast(null)}><X size={15}/></button></div>}
    {modal && <div className="modal-backdrop" onClick={() => setModal(null)}><section className="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title" onClick={e => e.stopPropagation()}><div className="modal-heading"><h2 id="modal-title">{modal === 'projects' ? '我的本地项目' : modal === 'assets' ? '本地素材库' : '关于这个工作台'}</h2><button className="icon-button" aria-label="关闭弹窗" onClick={() => setModal(null)}><X size={19}/></button></div>{modal === 'projects' ? <><p className="muted">项目、素材与任务在本机保存。{mode === 'live' && '真实生成时，所选素材会上传至模型服务。'}</p><button className="button primary compact" onClick={newProject} disabled={locked}><Plus size={15}/>新建草稿</button><div className="project-list">{projects.length ? projects.map(p => <button key={p.id} disabled={locked} onClick={() => void openProject(p)}><span className="project-list-icon"><Clapperboard size={19}/></span><div><strong>{p.title}</strong><span>{new Date(p.updatedAt).toLocaleString('zh-CN')} · {p.settings.duration} 秒</span></div>{p.id === project.id ? <span className="small-tag">当前</span> : <ChevronRight size={16}/>}</button>) : <p className="muted">还没有保存的项目，上传参考视频即可开始。</p>}</div></> : modal === 'assets' ? <><p className="muted">共 {assets.filter(a => a.kind !== 'frame').length} 个原始素材。点击「添加到项目」复用素材。{mode === 'live' && '真实生成时，所选素材会上传至模型服务。'}</p><div className="asset-library">{assets.filter(a => a.kind !== 'frame').map(asset => <div key={asset.id} className="library-item"><div className="library-preview">{asset.kind === 'reference' ? <video src={asset.url} muted preload="metadata"/> : asset.kind === 'audio' ? <AudioLines size={28}/> : <img src={asset.url} alt={asset.name}/>}</div><span className="small-tag">{labels[asset.kind]}</span><strong title={asset.name}>{asset.name}</strong><span>{formatBytes(asset.size)}</span><button className="button secondary compact" disabled={locked || project.assetIds.includes(asset.id) || project.referenceId === asset.id} onClick={() => { if (asset.kind === 'reference') { update({ referenceId: asset.id, frameIds: [], analysis: undefined, result: undefined, settings: { ...project.settings, duration: Math.min(durationMaximum, Math.max(4, Math.round(asset.duration || 12))) } }); setTab('reference'); setSelectedJob(''); } else update({ assetIds: [...project.assetIds, asset.id] }); setModal(null); notify('素材已添加到当前项目'); }}>{project.assetIds.includes(asset.id) || project.referenceId === asset.id ? '已在项目中' : '添加到项目'}</button></div>)}</div>{!assets.length && <p className="muted">还没有素材。请先上传参考视频。</p>}</> : <div className="help-content"><span className={`mode-badge ${mode}`}><span className="status-dot"/>{mode === 'live' && configured ? '生成接口已配置' : '生成接口未配置'} · {analysisMode === 'live' ? '模型分析' : '分析接口未配置'}</span><p>视频信息读取、抽帧与合成在本机完成。脚本分析与成片生成使用真实模型接口。模型分析需要独立配置视觉接口。</p><ol><li><strong>上传素材</strong><p>参考视频决定创意结构。可添加商品、人物、背景和音频，并在说明中引用。素材在本机保存；真实生成时，所选素材会上传至 {imageProvider === 'poryf' ? 'Poryf' : 'ToAPIs'}／秘塔模型服务。</p></li><li><strong>分析与编辑</strong><p>本机读取视频信息并提取关键帧。配置视觉接口后由真实模型识别画面并生成可编辑分镜。请逐镜确认画面、对白、来源时间和替换提示词。</p></li><li><strong>提交与预览</strong><p>任务固定提交时的配置，支持进度、取消与快照重试。先生成分镜图，再生成分镜视频，最后合成成片。取消仅停止本地等待，远端任务可能继续；重试会新建收费任务。导出会分别标记脚本与生成模式。</p></li></ol><div className="help-callout"><strong>模型适配器与配置</strong><p>已实现 ToAPIs／Poryf gpt-image-2 与秘塔 MiniMax-H3 生成适配器，当前生图源为 {imageProvider === 'poryf' ? 'Poryf' : 'ToAPIs'}。视觉分析使用单独配置的接口；未配置时明确停用。密钥由服务端配置；已配置不代表接口连通或效果已验证，需以实际任务为准。接入说明见项目 docs/provider-adapter.md。</p></div><p className="tiny muted">素材和任务保存在 .data 文件夹。每个生成结果均以真实模型返回及本地处理结果为准。</p></div>}</section></div>}
  </div>;
}

interface StoryboardEditorProps {
  project: Project; scene: Scene; scenes: Scene[]; assets: Asset[]; materials: Asset[]; frames: Asset[];
  reference?: Asset; selected: number; locked: boolean; unavailable: boolean; error: string;
  output?: NonNullable<Project['sceneOutputs']>[string]; outputStale: boolean;
  onSelect: (index: number) => void; onEdit: (patch: Partial<Scene>) => void;
  onSummary: (summary: string) => void; onOrganize: (action: 'add' | 'delete' | 'split' | 'merge' | 'up' | 'down') => void;
  onDuration: (duration: number) => void; onGenerate: (phase: 'images' | 'videos', id: string) => void; onAnalyze: () => void;
}
function TimeInput({ label, value, min = 0, max, disabled, onCommit }: { label: string; value: number; min?: number; max?: number; disabled: boolean; onCommit: (value: number) => void }) {
  const [draft, setDraft] = useState(String(roundTime(value)));
  useEffect(() => setDraft(String(roundTime(value))), [value]);
  const commit = () => {
    const next = Number(draft);
    if (draft.trim() && Number.isFinite(next) && next >= min && (max === undefined || next <= max)) onCommit(next);
    else setDraft(String(roundTime(value)));
  };
  return <input aria-label={label} type="number" step="0.1" min={min} max={max} value={draft} disabled={disabled} onChange={event => setDraft(event.target.value)} onBlur={commit} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); } }}/>;
}
function StoryboardEditor({ project, scene, scenes, assets, materials, frames, reference, selected, locked, unavailable, error, output, outputStale, onSelect, onEdit, onSummary, onOrganize, onDuration, onGenerate, onAnalyze }: StoryboardEditorProps) {
  const frame = frames.find(asset => asset.id === scene.frameId);
  const { sourceStart, sourceEnd } = sourceRange(scene, project.settings.duration, reference?.duration || project.settings.duration);
  const materialMode = scene.assetIds === undefined ? 'global' : scene.assetIds.length ? 'selected' : 'original';
  const selectedIds = scene.assetIds ?? project.assetIds;
  const fields = [ ['shotSize','景别 / 角度'], ['action','人物 / 商品动作'], ['expression','表情 / 视线'], ['props','角色 / 道具'], ['sound','音效 / BGM'], ['marketingRole','内容结构 / 营销作用'] ] as const;
  return <>
    <div className="analysis-banner"><span className="small-tag">{project.analysis?.mode==='manual'?'人工分镜':'视频分析'}</span><p>{project.analysis?.mode==='manual'?'此分镜由人工编辑，未经过模型识别。请核对画面、台词与来源时间。':'核对画面与台词，指定每镜替换素材，再分阶段生成。'}</p><button className="text-button" disabled={locked} onClick={onAnalyze}><RotateCcw size={12}/>重新分析</button></div>
    <label className="summary-label">脚本概述<textarea aria-label="脚本概述" disabled={locked} value={project.analysis?.summary || ''} onChange={event => onSummary(event.target.value)}/></label>
    <div className="scene-strip">{scenes.map((item,index) => {
      const preview = project.sceneOutputs?.[item.id]?.imageUrl || frames.find(asset => asset.id === item.frameId)?.url;
      return <button key={item.id} className={selected === index ? 'selected' : ''} onClick={() => onSelect(index)}>{preview ? <img src={preview} alt={`分镜 ${index + 1} 预览`}/> : <Film size={24}/>}<span><strong>镜头 {String(index + 1).padStart(2,'0')}</strong><small>{item.start}–{item.end}s</small></span><em className="scene-output-tag">{project.sceneOutputs?.[item.id]?.videoUrl ? '视频已就绪' : project.sceneOutputs?.[item.id]?.imageUrl ? '分镜图已就绪' : '待生成'}</em></button>;
    })}</div>
    <div className="scene-toolbar" aria-label="分镜组织操作">
      <button className="button secondary compact" disabled={locked} onClick={() => onOrganize('add')}><Plus size={13}/>新增</button>
      <button className="button secondary compact" disabled={locked || scene.end - scene.start < 0.2} onClick={() => onOrganize('split')}><Scissors size={13}/>拆分</button>
      <button className="button secondary compact" disabled={locked || selected === scenes.length - 1} onClick={() => onOrganize('merge')}><Layers3 size={13}/>合并下一镜</button>
      <button className="button secondary compact" disabled={locked || selected === 0} onClick={() => onOrganize('up')}><ArrowUp size={13}/>上移</button>
      <button className="button secondary compact" disabled={locked || selected === scenes.length - 1} onClick={() => onOrganize('down')}><ArrowDown size={13}/>下移</button>
      <button className="button secondary compact" disabled={locked || scenes.length < 2} onClick={() => onOrganize('delete')}><Trash2 size={13}/>删除</button>
    </div>
    <div className="scene-editor">
      <div className="scene-editor-title"><h3>镜头 {String(selected + 1).padStart(2,'0')}</h3><span className="target-range">目标 {scene.start}–{scene.end} 秒</span></div>
      <div className="scene-timing-grid">
        <label>原片开始时间<TimeInput key={`${scene.id}-source-start`} label="原片开始时间" value={sourceStart} min={0} max={Math.max(0, sourceEnd - 0.001)} disabled={locked} onCommit={value => onEdit({ sourceStart: value })}/></label>
        <label>原片结束时间<TimeInput key={`${scene.id}-source-end`} label="原片结束时间" value={sourceEnd} min={sourceStart + 0.001} max={reference?.duration} disabled={locked} onCommit={value => onEdit({ sourceEnd: value })}/></label>
        <label>目标镜头时长<TimeInput key={`${scene.id}-target-duration`} label="目标镜头时长" value={scene.end - scene.start} min={0.1} max={project.settings.duration} disabled={locked || scenes.length === 1} onCommit={onDuration}/></label>
      </div>
      <p className="scene-timing-note">调整镜头时长会按比例分配其余镜头；目标时间轴始终连续覆盖 {project.settings.duration} 秒。</p>
      <label>镜头标题<input aria-label="镜头标题" maxLength={200} value={scene.title} disabled={locked} onChange={event => onEdit({ title: event.target.value })}/></label>
      <label>画面描述<textarea aria-label="画面描述" rows={3} maxLength={8000} value={scene.description} disabled={locked} onChange={event => onEdit({ description: event.target.value })}/></label>
      <div className="scene-two-columns"><label>镜头语言<input aria-label="镜头语言" maxLength={2000} value={scene.camera} disabled={locked} onChange={event => onEdit({ camera: event.target.value })}/></label><label>对白 / 旁白<input aria-label="对白或旁白" maxLength={8000} value={scene.dialogue} placeholder="此镜头没有对白" disabled={locked} onChange={event => onEdit({ dialogue: event.target.value })}/></label></div>
      <div className="scene-structure-grid">{fields.map(([field,label]) => <label key={field}>{label}<textarea aria-label={label} rows={2} maxLength={2000} value={scene[field] || ''} disabled={locked} onChange={event => onEdit({ [field]: event.target.value })}/></label>)}</div>
      <label>原片关键帧<select aria-label="选择分镜关键帧" disabled={locked} value={scene.frameId || ''} onChange={event => onEdit({ frameId: event.target.value || undefined })}><option value="">未绑定关键帧</option>{frames.map((asset,index) => <option key={asset.id} value={asset.id}>{asset.timestamp === undefined ? `第 ${index + 1} 帧` : `${asset.timestamp.toFixed(2)} 秒`} · {asset.name}</option>)}</select></label>
      <fieldset className="scene-materials"><legend>本镜替换素材</legend><div className="scene-material-modes">
        <label><input type="radio" name={`materials-${scene.id}`} checked={materialMode === 'global'} disabled={locked} onChange={() => onEdit({ assetIds: undefined })}/>沿用全局素材</label>
        <label><input type="radio" name={`materials-${scene.id}`} checked={materialMode === 'selected'} disabled={locked || !materials.length} onChange={() => onEdit({ assetIds: materials.map(asset => asset.id) })}/>指定素材</label>
        <label><input type="radio" name={`materials-${scene.id}`} checked={materialMode === 'original'} disabled={locked} onChange={() => onEdit({ assetIds: [] })}/>保留原片元素</label>
      </div>{materialMode !== 'original' && <div className="scene-material-options">{materials.map(asset => <label key={asset.id}><input type="checkbox" disabled={locked || materialMode === 'global'} checked={selectedIds.includes(asset.id)} onChange={event => onEdit({ assetIds: event.target.checked ? [...selectedIds, asset.id] : selectedIds.filter(id => id !== asset.id) })}/><strong>{assetAlias(asset, assets)}</strong><span title={asset.name}>{asset.name}</span></label>)}</div>}<p>{materialMode === 'original' ? '本镜不指定替换素材；请在提示词中明确保留的画面和声音。' : materialMode === 'global' ? '沿用左侧全部已选素材。切换“指定素材”后可为每镜分别选择。' : '只有勾选的素材会用于本镜生成。'}</p></fieldset>
      <label className="prompt-label"><span><Sparkles size={13}/>替换与生成提示词</span><textarea aria-label="替换与生成提示词" rows={4} maxLength={12000} value={scene.replacementPrompt} disabled={locked} onChange={event => onEdit({ replacementPrompt: event.target.value })}/></label>
      {materials.length > 0 && <div className="mention-bar scene-mentions"><span>插入引用</span>{materials.filter(asset => selectedIds.includes(asset.id)).map(asset => <button key={asset.id} disabled={locked} onClick={() => onEdit({ replacementPrompt: `${scene.replacementPrompt}${scene.replacementPrompt ? ' ' : ''}${assetAlias(asset, assets)} ` })}>{assetAlias(asset, assets)}</button>)}</div>}
    </div>
    <div className={`scene-output-preview ${outputStale ? 'stale' : ''}`}>
      <div className="field-heading"><label>原帧与本镜输出</label><span>{outputStale ? '旧输出已过期' : output ? '生成结果' : '尚未生成'}</span></div>
      {output?.label && <p className="output-label">{output.label}</p>}
      <div className="scene-comparison">
        <figure>{frame ? <img src={frame.url} alt="当前镜头原片关键帧"/> : <div className="scene-media-empty"><Film size={24}/>请选择原片关键帧</div>}<figcaption>原片关键帧{frame?.timestamp === undefined ? '' : ` · ${frame.timestamp.toFixed(2)} 秒`}</figcaption>{frame && <a href={`${frame.url}?download=1`} download><Download size={12}/>下载原帧</a>}</figure>
        <figure>{output?.imageUrl ? <img src={output.imageUrl} alt="当前镜头替换后的分镜图"/> : <div className="scene-media-empty"><ImagePlus size={24}/>待生成分镜图</div>}<figcaption>{outputStale ? '旧分镜图 · 已过期' : '替换后分镜图'}</figcaption>{output?.imageUrl && <a href={`${output.imageUrl}${output.imageUrl.includes('?') ? '&' : '?'}download=1`} download><Download size={12}/>下载分镜图</a>}</figure>
      </div>
      {output?.videoUrl && <div className="scene-video-output"><video key={`${scene.id}-${output.updatedAt}`} src={output.videoUrl} controls preload="metadata" aria-label="当前分镜视频预览"/><div><span>{outputStale ? '旧分镜视频 · 已过期' : `分镜视频${output.duration ? ` · ${output.duration} 秒` : ''}`}</span><a href={`${output.videoUrl}${output.videoUrl.includes('?') ? '&' : '?'}download=1`} download><Download size={12}/>下载本镜视频</a></div></div>}
      {project.voiceovers?.[scene.id] && assets.find(asset => asset.id === project.voiceovers![scene.id].assetId) && <div className="scene-voice-preview"><strong>本镜角色配音</strong><audio controls preload="metadata" aria-label="本镜角色配音试听" src={assets.find(asset => asset.id === project.voiceovers![scene.id].assetId)?.url}/></div>}
      <div className="scene-generation-actions"><button className="button secondary compact" disabled={locked || unavailable || Boolean(error)} onClick={() => onGenerate('images', scene.id)}><ImagePlus size={14}/>{output?.imageUrl ? '重做本镜图片' : '生成本镜图片'}</button><button className="button secondary compact" disabled={locked || unavailable || Boolean(error) || !project.sceneOutputs?.[scene.id]?.imageUrl} onClick={() => onGenerate('videos', scene.id)}><Film size={14}/>{output?.videoUrl ? '重做本镜视频' : '生成本镜视频'}</button></div>
      {reference && <details className="source-segment-preview"><summary>播放原片对应片段 · {sourceStart}–{sourceEnd} 秒</summary><video key={`${scene.id}-${sourceStart}-${sourceEnd}`} controls preload="metadata" src={`${reference.url}#t=${sourceStart},${sourceEnd}`} aria-label="原片对应片段预览"/></details>}
    </div>
    {error && <div className="validation-message">{error}</div>}
    <div className="scene-bottom"><span>{selected + 1} / {scenes.length} 个镜头</span><div><button className="button secondary compact" disabled={selected === 0} onClick={() => onSelect(selected - 1)}><ArrowLeft size={14}/>上一个</button><button className="button secondary compact" disabled={selected >= scenes.length - 1} onClick={() => onSelect(selected + 1)}>下一个<ArrowRight size={14}/></button></div></div>
  </>;
}

function EmptyState({ kind }: { kind: Tab }) {
  return <div className="empty-state"><div className="empty-art"><div className="art-orbit orbit-one"/><div className="art-orbit orbit-two"/><div className="art-card card-back"><div className="art-line"/><div className="art-line short"/><div className="art-image"><div className="bottle"><div className="bottle-cap"/><div className="bottle-label"><span>BOTANIC</span><i/><small>DAILY ESSENCE</small></div></div><div className="bottle-shadow"/></div><div className="art-lines"><i/><i/><i/></div></div><div className="art-mini"><ScanLine size={20}/><span>让创意重新生长</span><span className="art-check"><Check size={10}/></span></div><div className="art-spark"><Sparkles size={20}/></div></div><span className="eyebrow">YOUR NEXT CREATION STARTS HERE</span><h2>{kind === 'reference' ? '从一段好视频开始' : kind === 'storyboard' ? '把创意拆成每个镜头' : '你的下一条作品，正在路上'}</h2><p>{kind === 'reference' ? '上传参考视频，添加你的商品与人物。\n一步步把参考创意变成自己的表达。' : kind === 'storyboard' ? '先上传并分析参考视频。\n脚本、镜头和替换提示词都可以由你调整。' : '确认脚本与分镜后，提交生成任务。\n模型未配置时无法提交生成。'}</p><div className="empty-steps"><span><Upload size={13}/>上传参考</span><ChevronRight size={11}/><span><ScanLine size={13}/>编辑分镜</span><ChevronRight size={11}/><span><WandSparkles size={13}/>生成视频</span></div></div>;
}
