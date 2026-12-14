export interface PollScheduler {
  set(callback: () => void, milliseconds: number): number;
  clear(handle: number): void;
}

/** Polls read-only work and discards responses from hidden pages or old owners. */
export class TaskPoller<T> {
  private generation = 0;
  private owner = '';
  private timer?: number;
  constructor(private readonly options: {
    fetch(): Promise<T>;
    currentOwner(): string;
    value(value: T): void;
    error(error: unknown): void;
    continue?(value: T): boolean;
    intervalMs?: number;
    scheduler?: PollScheduler;
  }) {}
  start(owner: string): void {
    if (!owner || this.owner === owner) return;
    this.stop(); this.owner = owner;
    void this.tick(this.generation, owner);
  }
  stop(): void {
    this.generation++; this.owner = '';
    if (this.timer !== undefined) this.scheduler().clear(this.timer);
    this.timer = undefined;
  }
  private scheduler(): PollScheduler {
    return this.options.scheduler || { set: (callback, delay) => setTimeout(callback, delay), clear: handle => clearTimeout(handle) };
  }
  private active(generation: number, owner: string): boolean {
    return generation === this.generation && this.owner === owner && this.options.currentOwner() === owner;
  }
  private async tick(generation: number, owner: string): Promise<void> {
    if (!this.active(generation, owner)) return;
    let shouldContinue = true;
    try {
      const value = await this.options.fetch();
      if (!this.active(generation, owner)) return;
      this.options.value(value);
      shouldContinue = this.options.continue?.(value) !== false;
    } catch (error) {
      if (!this.active(generation, owner)) return;
      this.options.error(error);
    }
    if (!this.active(generation, owner)) return;
    if (!shouldContinue) { this.stop(); return; }
    this.timer = this.scheduler().set(() => { this.timer = undefined; void this.tick(generation, owner); }, this.options.intervalMs || 4000);
  }
}

export type TaskAction = 'cancel' | 'retry' | 'resume' | 'repair';
export interface TaskActionIntent {
  action: TaskAction;
  taskId: string;
  startedAt: number;
  sourceUpdatedAt: string;
  knownRetryIds: string[];
  repair?:{fingerprint:string;sceneId:string;assetIds:string[]};
}
interface IntentStorage {
  getStorageSync(key: string): unknown;
  setStorageSync(key: string, value: unknown): void;
  removeStorageSync(key: string): void;
}

/** A lost mutation response is an unknown outcome, never permission to re-POST. */
export class TaskActionLedger {
  constructor(private readonly storage: IntentStorage, private readonly apiBaseUrl: string) {
    if (!apiBaseUrl) throw new Error('缺少任务记录所属后台地址');
  }
  private key(owner: string, taskId: string): string {
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(owner) || !/^[a-f0-9-]{36}$/.test(taskId)) throw new Error('任务记录所属账号或编号无效');
    return 'yunshu.mp.task-action.v2:' + this.apiBaseUrl + ':' + owner + ':' + taskId;
  }
  read(owner: string, taskId: string): TaskActionIntent | undefined {
    const raw = this.storage.getStorageSync(this.key(owner, taskId));
    if (!raw) return undefined;
    if (typeof raw !== 'object') throw new Error('本机任务操作记录无法确认，请先核对任务状态');
    const value = raw as Partial<TaskActionIntent> & { ownerId?: string; apiBaseUrl?: string; schemaVersion?: number };
    if (value.schemaVersion !== 2 || value.ownerId !== owner || value.apiBaseUrl !== this.apiBaseUrl || !['cancel', 'retry', 'resume', 'repair'].includes(value.action || '') || value.taskId !== taskId || typeof value.startedAt !== 'number' || !Number.isFinite(value.startedAt) || typeof value.sourceUpdatedAt !== 'string' || !Array.isArray(value.knownRetryIds) || value.knownRetryIds.some(id => typeof id !== 'string')) throw new Error('本机任务操作记录无法确认，请先核对任务状态');
    const repair=value.repair;
    if(value.action==='repair'&&(!repair||!/^[a-f0-9]{64}$/.test(repair.fingerprint)||typeof repair.sceneId!=='string'||!repair.sceneId||repair.sceneId.length>200||!Array.isArray(repair.assetIds)||!repair.assetIds.length||repair.assetIds.length>50||new Set(repair.assetIds).size!==repair.assetIds.length||repair.assetIds.some(id=>typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id))))throw new Error('本机原稿绑定记录无法确认，请先核对任务状态');
    return { action: value.action as TaskAction, taskId, startedAt: value.startedAt, sourceUpdatedAt: value.sourceUpdatedAt, knownRetryIds: [...value.knownRetryIds],...(value.action==='repair'&&repair?{repair:{fingerprint:repair.fingerprint,sceneId:repair.sceneId,assetIds:[...repair.assetIds]}}:{}) };
  }
  write(owner: string, value: TaskActionIntent): void { this.storage.setStorageSync(this.key(owner, value.taskId), { action: value.action, taskId: value.taskId, startedAt: value.startedAt, sourceUpdatedAt: value.sourceUpdatedAt, knownRetryIds: [...value.knownRetryIds],...(value.action==='repair'&&value.repair?{repair:{...value.repair,assetIds:[...value.repair.assetIds]}}:{}), schemaVersion: 2, ownerId: owner, apiBaseUrl: this.apiBaseUrl }); }
  clear(owner: string, taskId: string): void { this.storage.removeStorageSync(this.key(owner, taskId)); }
}

export function recoveredRetry<T extends { id: string; retryOf?: string }>(tasks: T[], intent: TaskActionIntent): T | undefined {
  if (intent.action !== 'retry') return undefined;
  return tasks.find(task => task.retryOf === intent.taskId && !intent.knownRetryIds.includes(task.id));
}

export const isActiveTask = (status: string): boolean => status === 'queued' || status === 'running';
export const statusLabel = (status: string): string => ({ queued: '排队中', running: '生成中', succeeded: '已完成', failed: '未完成', cancelled: '已取消' }[status] || '状态待核对');
export const modeLabel = (mode: string): string => ({ mock: '模拟结果', local: '本地处理', live: '在线生成' }[mode] || '');
export const toolLabel = (tool: string): string => ({ image: 'AI图片', video: 'AI视频', clone: '参考复刻', 'image-set': '商详套图', 'image-plan': '商品分析', director: '智能编导', prompt: '提示词辅助', quality: '画质增强', erase: '区域擦除', editor: '剪辑导出', speech: '角色配音', 'extract-audio': '提取音频', frames: '视频抽帧', 'voice-convert': '声音转换' }[tool] || '创作任务');
export function shortTime(value: string): string {
  const date = new Date(value); if (!Number.isFinite(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
