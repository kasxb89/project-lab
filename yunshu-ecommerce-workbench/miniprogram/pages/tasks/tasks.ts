import { getMotionPreference } from '../../lib/motion';
import { configurationError, getAuth, getWorkspace } from '../../lib/runtime';
import type { CreativeTask } from '../../lib/business';
import { modeLabel, shortTime, statusLabel, TaskPoller, toolLabel } from '../../lib/task-poller';

const filters = [{ id: 'all', name: '全部' }, { id: 'active', name: '进行中' }, { id: 'succeeded', name: '已完成' }, { id: 'failed', name: '未完成' }, { id: 'cancelled', name: '已取消' }];
function rows(tasks: CreativeTask[], filter: string) {
  return tasks.filter(task => filter === 'all' || filter === 'active' ? filter === 'all' || ['queued', 'running'].includes(task.status) : task.status === filter).map(task => ({
    id: task.id, title: toolLabel(task.tool), prompt: task.prompt || '查看任务详情', status: task.status,
    statusLabel: statusLabel(task.status), modeLabel: modeLabel(task.mode), stage: task.stage,
    progress: Math.max(0, Math.min(100, Math.round(task.progress || 0))), time: shortTime(task.createdAt),
  }));
}

Page({
  data:{reduceMotion:getMotionPreference(wx), authenticated: false, checking: true, loading: false, filter: 'all', filters, tasks: rows([], 'all'), error: configurationError(), total: 0 },
  owner: '', visible: false, allTasks: [] as CreativeTask[], poller: undefined as TaskPoller<CreativeTask[]> | undefined,
  unsubscribe: undefined as (() => void) | undefined,
  onLoad() {
    if (configurationError()) { this.setData({ checking: false }); return; }
    this.poller = new TaskPoller({ fetch: () => getWorkspace().tasks(), currentOwner: () => getAuth().snapshot().ownerId,
      value: tasks => { this.allTasks = tasks; this.setData({ tasks: rows(tasks, this.data.filter), total: tasks.length, loading: false, error: '' }); },
      error: error => this.setData({ error: error instanceof Error ? error.message : '任务列表暂时无法读取', loading: false }), intervalMs: 5000 });
    this.unsubscribe = getAuth().subscribe(state => {
      const owner = state.authenticated ? state.ownerId : '';
      if (this.owner !== owner) { this.poller?.stop(); this.owner = owner; this.allTasks = []; this.setData({ tasks: [], total: 0, error: '' }); }
      this.setData({ authenticated: state.authenticated, checking: state.checking || !state.initialized });
      if (this.visible && owner) { this.setData({ loading: this.allTasks.length === 0 }); this.poller?.start(owner); }
    });
  },
  onShow() {this.setData({reduceMotion:getMotionPreference(wx)}); this.visible = true; if (this.owner) { this.setData({ loading: this.allTasks.length === 0 }); this.poller?.start(this.owner); } },
  onHide() { this.visible = false; this.poller?.stop(); },
  onUnload() { this.onHide(); this.unsubscribe?.(); },
  selectFilter(event: TapEvent) { const filter = event.currentTarget.dataset.filter || 'all'; this.setData({ filter, tasks: rows(this.allTasks, filter) }); },
  open(event: TapEvent) { wx.navigateTo({ url: '/pages/task-detail/task-detail?id=' + event.currentTarget.dataset.id }); },
  login() { wx.navigateTo({ url: '/pages/login/login' }); },
  create() { wx.switchTab({ url: '/pages/create/create' }); },
  refresh() { if (!this.owner) return; this.poller?.stop(); this.setData({ loading: true, error: '' }); this.poller?.start(this.owner); },
});
