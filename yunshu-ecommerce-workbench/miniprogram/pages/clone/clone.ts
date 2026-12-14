import { getMotionPreference } from '../../lib/motion';
import { RolesApi } from '../../lib/roles';
import type { RoleRecord } from '../../lib/roles';
import { addRoleBinding,retainedRoleBindings,validateRoleBindings } from '../../lib/role-references';
import type { Asset, ModelDescriptor, Quote } from '../../lib/business';
import { getAuth, getWorkspace, configurationError } from '../../lib/runtime';
import { readAssetSelection, writeAssetSelection } from '../../lib/asset-selection';
import { materialRole, materialType, readSubmission, clearSubmission, submitCreation, validQuote } from '../../lib/creation';
import { CLONE_LANGUAGES, applyCloneModel, blankClone, cloneInput, cloneLimits, loadClone, normalizeClone, saveClone } from '../../lib/clone';
import type { CloneDraft } from '../../lib/clone';
import { config } from '../../config';
import { WorkbenchApi,WorkbenchStore } from '../../lib/workbench';
import { cloneWorkbenchDraft } from './workbench-draft';

const message = (error: unknown): string => error instanceof Error ? error.message : '暂时无法完成，请稍后重试';
const roleLabels: Record<string, string> = { reference: '原参考', product: '替换商品', person: '替换人物', background: '替换背景', audio: '声音参考' };
const confirm = (title: string, content: string): Promise<boolean> => new Promise(resolve => wx.showModal({ title, content, confirmText: '确认', cancelText: '取消', success: result => resolve(result.confirm), fail: () => resolve(false) }));

Page({
  data:{reduceMotion:getMotionPreference(wx),
    authenticated: false, checking: true, loading: false, busy: false, error: configurationError(), draft: blankClone(),
    models: [] as ModelDescriptor[], modelNames: [] as string[], modelIndex: 0, modelName: '选择视频模型', modelState: '', unavailable: true, parameterError: '', parameterRefreshable: false,
    ratios: [] as string[], ratioLabels: [] as string[], ratioIndex: 0, resolutions: [] as string[], resolutionIndex: 0,
    durations: [] as number[], durationLabels: [] as string[], durationIndex: 0, languages: CLONE_LANGUAGES, languageIndex: 1,
    references: [] as { id: string; name: string; duration: string }[], materials: [] as { id: string; name: string; kind: string; role: string }[],
    roles: [] as {id:string;title:string}[],roleNames:[] as string[],boundRoleNames:'未绑定',sourceSummary: '尚未选择原参考视频', referenceHint: '', durationHint: '', submissionState: '', taskId: '',
  },
  allRoles: [] as RoleRecord[],owner: '', videos: [] as ModelDescriptor[], allAssets: [] as Asset[], epoch: 0, alive: true, visible: false, pickerExpected: false,
  unsubscribe: undefined as (() => void) | undefined,
  onLoad() {
    if (configurationError()) { this.setData({ checking: false }); return; }
    this.unsubscribe = getAuth().subscribe(state => {
      const owner = state.authenticated ? state.ownerId : '', changed = this.owner !== owner;
      if (changed) {
        this.epoch++; this.owner = owner; this.allAssets = []; this.allRoles=[]; this.videos = []; this.pickerExpected = false;
        this.setData({ draft: blankClone(),roles:[],roleNames:[],boundRoleNames:'未绑定', references: [], materials: [], models: [], modelNames: [], unavailable: true, parameterError: '', parameterRefreshable: false, taskId: '', submissionState: '', error: '', loading: false, busy: false });
      }
      this.setData({ authenticated: state.authenticated, checking: state.checking || !state.initialized });
      if (changed && owner) {
        try { this.setData({ draft: loadClone(wx, owner) }); if (this.visible) void this.load(); }
        catch (error) { this.setData({ error: message(error) }); }
      }
    });
  },
  onShow() {this.setData({reduceMotion:getMotionPreference(wx)}); this.visible = true; if (!configurationError() && getAuth().snapshot().authenticated) void this.load(); },
  onHide() { this.visible = false; this.epoch++; this.setData({ busy: false, loading: false }); },
  onUnload() { this.alive = false; this.visible = false; this.epoch++; this.unsubscribe?.(); },
  current(epoch: number, owner: string): boolean { const state = getAuth().snapshot(); return this.alive && this.visible && epoch === this.epoch && owner === this.owner && state.authenticated && state.ownerId === owner; },
  async load() {
    if (!this.owner || !this.data.authenticated || !this.visible) return;
    const epoch = ++this.epoch, owner = this.owner; this.setData({ loading: true, error: '' });
    try {
      const [catalog, assets,roles] = await Promise.all([getWorkspace().models(), getWorkspace().assets(),new RolesApi(getWorkspace()).list()]);
      if (!this.current(epoch, owner)) return;
      this.videos = catalog.videos; this.allAssets = assets;this.allRoles=roles;const choices=roles.filter(role=>!role.archived&&role.data.authorized===true);this.setData({roles:choices.map(role=>({id:role.id,title:role.title})),roleNames:['请选择角色形象',...choices.map(role=>role.title)]});
      const draft = loadClone(wx, owner), selected = this.pickerExpected ? readAssetSelection(wx, owner) : undefined;
      this.pickerExpected = false;
      this.update(selected ? { ...draft, assetIds: selected.assetIds, assetRoles: selected.assetRoles,roleIds:retainedRoleBindings(draft.roleIds||[],selected.assetIds,this.allRoles) } : draft);
    } catch (error) { if (this.current(epoch, owner)) this.setData({ error: message(error) }); }
    finally { if (this.current(epoch, owner)) this.setData({ loading: false }); }
  },
  update(next: CloneDraft) {
    const models = [...this.videos].sort((a, b) => ({ live: 0, mock: 1, unavailable: 2 }[a.executionMode] - { live: 0, mock: 1, unavailable: 2 }[b.executionMode]));
    // Existing drafts retain their selected model and parameters even when the
    // catalog changes. Only a blank model selection receives initial defaults.
    const model = next.modelId ? models.find(item => item.id === next.modelId) : !next.requireModelSelection?(models.find(item => item.executionMode !== 'unavailable') || models[0]):undefined;
    const restored = normalizeClone(next), draft = model && !restored.modelId&&!restored.requireModelSelection ? applyCloneModel(restored, model) : restored;
    const selected = draft.assetIds.map(id => this.allAssets.find(asset => asset.id === id && !asset.archived)).filter((asset): asset is Asset => !!asset);
    const sources = selected.filter(asset => materialType(asset) === 'video'), total = sources.reduce((sum, asset) => sum + (asset.duration || 0), 0);
    const ratios = model?.capabilities.ratios || [], resolutions = model?.capabilities.resolutions || [], durations = model?.capabilities.durations || [];
    const limits = model ? cloneLimits(model) : undefined;
    const parameterError = draft.requireModelSelection ? '原跨端草稿没有指定模型，已保留参数；请明确选择并应用当前视频模型。' : !model && draft.modelId ? '原视频模型已不在当前目录，已保留原设置；请主动选择其他模型。'
      : model && (!ratios.includes(draft.ratio) || !resolutions.some(value => value.toLowerCase() === draft.resolution.toLowerCase()) || !durations.includes(draft.duration))
        ? '模型支持范围已变化，已保留原比例、清晰度和时长；请重新选择参数后再提交。' : '';
    const intent = this.owner ? readSubmission(wx, this.owner, 'clone') : undefined;
    this.setData({ draft,boundRoleNames:(draft.roleIds||[]).map(id=>this.allRoles.find(role=>role.id===id)?.title||'原角色已失效').join('、')||'未绑定', models, modelNames: models.map(item => item.name + (item.executionMode === 'mock' ? ' · 本地模拟' : item.executionMode === 'unavailable' ? ' · 暂不可用' : '')),
      modelIndex: Math.max(0, models.findIndex(item => item.id === model?.id)), modelName: model?.name || (draft.modelId ? '原模型已移除，请重新选择' : '暂无可用视频模型'), modelState: model?.executionMode === 'mock' ? '本地模拟' : model?.executionMode === 'live' ? '已连接' : '暂不可用', unavailable: !model || model.executionMode === 'unavailable' || !!parameterError, parameterError, parameterRefreshable: !!model && model.executionMode !== 'unavailable',
      ratios, ratioLabels: ratios.map(value => value === 'auto' ? '自动' : value), ratioIndex: Math.max(0, ratios.indexOf(draft.ratio)), resolutions, resolutionIndex: Math.max(0, resolutions.indexOf(draft.resolution)),
      durations, durationLabels: durations.map(value => value + '秒'), durationIndex: Math.max(0, durations.indexOf(draft.duration)), languageIndex: Math.max(0, CLONE_LANGUAGES.indexOf(draft.language)),
      references: sources.map(asset => ({ id: asset.id, name: asset.name, duration: Number.isFinite(asset.duration) ? asset.duration + '秒' : '时长待核验' })),
      materials: selected.filter(asset => materialType(asset) !== 'video').map(asset => ({ id: asset.id, name: asset.name, kind: materialType(asset) === 'image' ? '图' : '音', role: roleLabels[materialRole(asset, draft.assetRoles)] })),
      sourceSummary: sources.length ? `${sources.length}段原参考 · ${sources.every(asset => Number.isFinite(asset.duration)) ? '合计' + Math.round(total * 10) / 10 + '秒' : '时长待核验'}` : '尚未选择原参考视频',
      referenceHint: limits ? `最多${limits.maxImages}张图片、${limits.maxVideos}段视频、${limits.maxAudio}段音频，合计${limits.total}项；视频总时长2–120秒。` : '请先选择视频模型。',
      durationHint: model?.protocol === 'metaso-h3' ? `H3当前目录最长${Math.max(...durations, 0)}秒目标成片，后台按需分段并合成。片段不等于最终成片。` : '目标时长以当前模型目录为准，生成结果请在任务详情查看最终成片。',
      submissionState: intent?.state || '', taskId: intent?.taskId || '' });
    if (this.owner) saveClone(wx, this.owner, draft);
  },
  change(patch: Partial<CloneDraft>) {
    if (this.data.busy || this.data.loading || this.data.submissionState || !this.owner) return;
    try { this.update({ ...this.data.draft, ...patch }); this.setData({ error: '' }); }
    catch (error) { this.setData({ error: message(error) }); }
  },
  changePrompt(event: InputEvent) { this.change({ prompt: event.detail.value }); },
  changeModel(event: PickerEvent) { const model = this.data.models[Number(event.detail.value)]; if (model) this.change(applyCloneModel(this.data.draft, model)); },
  reselectParameters() { const model = this.data.models.find(item => item.id === this.data.draft.modelId); if (model && model.executionMode !== 'unavailable') this.change(applyCloneModel(this.data.draft, model)); },
  changeRatio(event: PickerEvent) { const ratio = this.data.ratios[Number(event.detail.value)]; if (ratio) this.change({ ratio }); },
  changeResolution(event: PickerEvent) { const resolution = this.data.resolutions[Number(event.detail.value)]; if (resolution) this.change({ resolution }); },
  changeDuration(event: PickerEvent) { const duration = this.data.durations[Number(event.detail.value)]; if (duration) this.change({ duration }); },
  changeAudio(event: SwitchEvent) { this.change({ audio: event.detail.value }); },
  changeLanguage(event: PickerEvent) { const language = CLONE_LANGUAGES[Number(event.detail.value)]; if (language) this.change({ language }); },
  selectMaterials() {
    if (this.data.busy || this.data.loading || this.data.submissionState || !this.owner) return;
    try { saveClone(wx, this.owner, this.data.draft); writeAssetSelection(wx, this.owner, this.data.draft); this.pickerExpected = true; wx.navigateTo({ url: '/pages/assets/picker?select=1' }); }
    catch (error) { this.setData({ error: message(error) }); }
  },
  removeMaterial(event: TapEvent) {
    if (this.data.busy || this.data.loading || this.data.submissionState) return;
    const id = event.currentTarget.dataset.id, assetIds = this.data.draft.assetIds.filter(value => value !== id), assetRoles = { ...this.data.draft.assetRoles }; delete assetRoles[id];
    this.change({ assetIds, assetRoles,roleIds:retainedRoleBindings(this.data.draft.roleIds||[],assetIds,this.allRoles) });
  },
  useCurrentModel(){const model=this.data.models[this.data.modelIndex];if(model&&model.executionMode!=='unavailable')this.change(applyCloneModel(this.data.draft,model));},
  chooseRole(event:PickerEvent){const role=this.data.roles[Number(event.detail.value)-1];if(!role||this.data.busy||this.data.loading||this.data.submissionState)return;try{const model=this.data.models.find(model=>model.id===this.data.draft.modelId);this.change(addRoleBinding(this.data.draft,role.id,this.allRoles,this.allAssets,model?cloneLimits(model).total:15));}catch(error){this.setData({error:message(error)});}},
  clearRoles(){this.change({roleIds:[]});},
  login() { wx.navigateTo({ url: '/pages/login/login' }); },
  openTasks() { wx.switchTab({ url: '/pages/tasks/tasks' }); },
  openTask() { if (this.data.taskId) wx.navigateTo({ url: '/pages/task-detail/task-detail?id=' + this.data.taskId }); else this.openTasks(); },
  async openWorkbench() {
    if(!this.owner||!this.data.authenticated||this.data.checking||this.data.busy||this.data.loading)return;
    const owner=this.owner,epoch=this.epoch,draft=JSON.parse(JSON.stringify(this.data.draft)) as CloneDraft;this.setData({busy:true,error:''});
    try{
      const [info,assets]=await Promise.all([new WorkbenchApi(getWorkspace()).info(),getWorkspace().assets()]);if(!this.current(epoch,owner))return;
      const project=cloneWorkbenchDraft(draft,assets,info),store=new WorkbenchStore(wx,config.apiBaseUrl),previous=store.draft(owner),original=store.read(owner,'create');
      const overwrite=previous?'将覆盖工作台当前本机草稿“'+previous.title+'”。已保存的服务端项目仍保留。':'将创建一份新的工作台本机草稿。';
      if(!await confirm('转入高级分镜工作台',overwrite+'\n原深度复刻草稿与任务保留。'+(original&&original.state!=='known'?'原工作台创建结果仍未知，请先核对项目列表；本次新稿不取消原请求。':'')+'\n保留原说明、素材用途、比例、清晰度、时长与声音；工作台使用后台实际模型，不支持的原参数需你手动调整。此操作不创建服务器项目、不抽帧、不生成或收费。')||!this.current(epoch,owner))return;
      store.save(owner,project);store.clear(owner,'create');wx.navigateTo({url:'/pages/workbench/workbench'});
    }catch(error){if(this.current(epoch,owner))this.setData({error:message(error)});}
    finally{if(this.current(epoch,owner))this.setData({busy:false});}
  },
  async newCreation() {
    if (!this.owner || this.data.busy || this.data.loading) return;
    const owner = this.owner, epoch = this.epoch;
    const content = this.data.submissionState === 'unknown' || this.data.submissionState === 'submitting' ? '上次提交结果尚未确认，请先核对任务中心。新建将开启一次新的生成操作，可能产生新的费用。' : '新建空白复刻，原任务仍保留在任务中心。';
    if (!await confirm('新建复刻', content) || !this.current(epoch, owner)) return;
    try { clearSubmission(wx, owner, 'clone'); writeAssetSelection(wx, owner, { assetIds: [], assetRoles: {} }); this.update(blankClone()); this.setData({ error: '' }); }
    catch (error) { this.setData({ error: message(error) }); }
  },
  async submit() {
    if (this.data.busy || this.data.loading || this.data.submissionState || this.data.unavailable || !this.owner || !this.data.authenticated || this.data.checking) return;
    const epoch = this.epoch, owner = this.owner; this.setData({ busy: true, error: '' });
    try {
      validateRoleBindings(this.data.draft.roleIds||[],this.data.draft.assetIds,this.data.draft.assetRoles,this.allRoles,this.allAssets);
      const model = this.data.models.find(item => item.id === this.data.draft.modelId), input = cloneInput(this.data.draft, model, this.allAssets);
      saveClone(wx, owner, this.data.draft);
      const quote: Quote = await getWorkspace().quote(input);
      if (!this.current(epoch, owner)) return;
      if (!validQuote(quote)) throw new Error('无法确认本次报价，请稍后再试');
      if (quote.enabled && quote.chargeable && !quote.sufficientBalance) throw new Error('当前积分不足，请先检查账号余额');
      const pricing = model!.executionMode === 'mock' ? '本地模拟，仅验证流程，不调用真实生成模型。' : quote.enabled ? `本次预计${quote.credits}积分。` : '本次未启用积分计费，模型调用仍可能产生费用。';
      if (!await confirm('确认深度复刻', `${model!.name} · ${this.data.draft.ratio} · ${this.data.draft.resolution} · 目标${this.data.draft.duration}秒\n${this.data.sourceSummary}\n${pricing}`) || !this.current(epoch, owner)) return;
      const task = await submitCreation(wx, owner, input, () => {
        if (!this.current(epoch, owner)) return Promise.reject(new Error('页面或账号已改变，请重新打开复刻页'));
        return getWorkspace().generate({ ...input, quoteFingerprint: quote.fingerprint });
      });
      if (this.current(epoch, owner)) { this.update(this.data.draft); wx.navigateTo({ url: '/pages/task-detail/task-detail?id=' + task.id }); }
    } catch (error) {
      if (this.current(epoch, owner)) {
        try { this.update(this.data.draft); } catch { /* A storage failure must not trigger another submission or mask the original failure. */ }
        this.setData({ error: message(error) + (this.data.submissionState ? ' 请先核对任务中心，勿重复提交。' : '') });
      }
    } finally { if (this.current(epoch, owner)) this.setData({ busy: false }); }
  },
});
