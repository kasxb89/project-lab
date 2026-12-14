import { getAuth, getWorkspace, configurationError } from '../../lib/runtime';
import type { Asset } from '../../lib/business';
import { assetCategory, defaultMaterialRole, filterAssets, formatAssetSize, readAssetSelection, writeAssetSelection, validateNativeUpload } from '../../lib/asset-selection';
import type { AssetCategory, MaterialRole, NativeMediaFile } from '../../lib/asset-selection';
import { MotionPresence,getMotionPreference } from '../../lib/motion';

interface AssetView extends Asset { category: AssetCategory; categoryLabel: string; sizeLabel: string; localUrl: string; thumbnailState:'idle'|'loading'|'failed'|'ready'; selected: boolean; roleIndex: number; roleLabel: string; }
interface ThumbnailRequest {id:string;owner:string;epoch:number;version:number;ownerVersion:number;}
interface Preview { id: string; name: string; category: AssetCategory; localUrl: string; }
const imageRoles: MaterialRole[] = ['product', 'person', 'background', 'reference'];
const roleLabels = ['商品', '人物', '背景', '图片'];
const categoryLabels: Record<AssetCategory, string> = { image: '图片', video: '视频', audio: '音频', other: '文件' };
const message = (error: unknown) => error instanceof Error ? error.message : '操作未完成，请稍后重试';
function modal(options: { title: string; content: string; editable?: boolean; placeholderText?: string; confirmText: string }): Promise<{ confirm: boolean; content?: string }> {
  return new Promise(resolve => wx.showModal({ ...options, success: resolve, fail: () => resolve({ confirm: false }) }));
}

export function registerAssetsPage(pickerMode = false): void {
Page({
  data: {
    authenticated: false, checking: true, loading: false, selectMode: pickerMode, category: 'all', search: '',
    assets: [] as AssetView[], total: 0, selectedCount: 0,
    roleLabels, uploading: false, uploadProgress: 0, busyId: '', error: configurationError(), preview: null as Preview | null,previewDisplay:null as {name:string;category:AssetCategory}|null,previewMounted:false,previewPhase:'hidden',reduceMotion:getMotionPreference(wx),
  },
  allAssets: [] as Asset[], localMedia: new Map<string, string>(),
  selectedIds: [] as string[], selectedRoles: {} as Record<string, MaterialRole>,
  owner: '', active: false, disposed: false, selectionLoaded: false, loadVersion: 0, operationVersion: 0,
  thumbnailEpoch:0,thumbnailOwnerVersion:0,thumbnailSignature:'',thumbnailObserver:undefined as NativeIntersectionObserver|undefined,
  thumbnailQueue:[] as ThumbnailRequest[],thumbnailQueued:new Set<string>(),thumbnailBusy:new Map<string,ThumbnailRequest>(),thumbnailInFlight:0,
  thumbnailVisible:new Set<string>(),
  thumbnailFailed:new Set<string>(),thumbnailRefresh:new Set<string>(),thumbnailFallback:false,thumbnailFallbackOffset:0,
  unsubscribe: undefined as (() => void) | undefined,previewMotion:undefined as MotionPresence|undefined,
  previewPresence():MotionPresence {if(!this.previewMotion)this.previewMotion=new MotionPresence({publish:state=>this.setData({previewMounted:state.mounted,previewPhase:state.phase,...(!state.mounted?{previewDisplay:null}:{})}),reduced:()=>this.data.reduceMotion});return this.previewMotion;},
  showPreview(preview:Preview){this.setData({preview,previewDisplay:{name:preview.name,category:preview.category}});this.previewPresence().show();},
  resetPreview(){this.previewMotion?.reset();this.setData({preview:null,previewDisplay:null,previewMounted:false,previewPhase:'hidden'});},
  onLoad() {
    this.setData({ selectMode: pickerMode });
    if (configurationError()) { this.setData({ checking: false }); return; }
    this.unsubscribe = getAuth().subscribe(state => {
      const owner = state.authenticated ? state.ownerId : '';
      this.setData({ authenticated: state.authenticated, checking: state.checking || !state.initialized });
      if (owner !== this.owner) {
        this.resetPreview();this.thumbnailOwnerVersion++;this.invalidateThumbnails();this.thumbnailFailed.clear();this.thumbnailRefresh.clear();
        this.owner = owner; this.loadVersion++; this.operationVersion++; this.allAssets = []; this.localMedia.clear(); this.selectedIds = []; this.selectedRoles = {}; this.selectionLoaded = false;
        this.setData({ assets: [], total: 0, selectedCount: 0, preview: null, busyId: '', uploading: false, loading: false });
        if (owner && this.active) void this.reload();
      }
    });
  },
  onShow() { this.active = true;this.setData({reduceMotion:getMotionPreference(wx)});this.previewMotion?.finish(); if (!configurationError()) void this.reload(); },
  onHide() { this.active = false; this.loadVersion++; this.invalidateThumbnails();this.resetPreview(); },
  onUnload() {this.resetPreview();this.previewMotion=undefined; this.disposed = true; this.active = false; this.loadVersion++; this.operationVersion++;this.thumbnailOwnerVersion++;this.invalidateThumbnails();this.thumbnailFailed.clear();this.thumbnailRefresh.clear();this.unsubscribe?.(); this.localMedia.clear(); },
  onReachBottom(){if(this.thumbnailFallback&&this.active&&!this.disposed)this.moreFallbackThumbnails();},
  current(owner: string): boolean { return !this.disposed && getAuth().snapshot().authenticated && getAuth().snapshot().ownerId === owner; },
  login() { wx.navigateTo({ url: '/pages/login/login' }); },
  async reload(event?:TapEvent) {
    const state = getAuth().snapshot(); if (!state.authenticated || !this.active || this.disposed) return;
    const owner = state.ownerId, version = ++this.loadVersion;
    if(event?.currentTarget){for(const id of this.thumbnailFailed)this.thumbnailRefresh.add(id);this.thumbnailFailed.clear();}
    this.invalidateThumbnails();
    this.setData({ loading: true, error: '' });
    try {
      const assets = await getWorkspace().assets();
      if (!this.active || !this.current(owner) || version !== this.loadVersion) return;
      this.allAssets = assets;
      if (this.data.selectMode) {
        // Local in-progress choices take precedence while this picker stays open.
        if (!this.selectionLoaded) { const selection = readAssetSelection(wx, owner); this.selectedIds = selection.assetIds; this.selectedRoles = selection.assetRoles; this.selectionLoaded = true; }
        const available = new Set(assets.filter(asset => !asset.archived).map(asset => asset.id));
        this.selectedIds = this.selectedIds.filter(id => available.has(id));
        for (const id of this.selectedIds) {
          const asset = assets.find(item => item.id === id)!;
          if (assetCategory(asset) !== 'image' || !imageRoles.includes(this.selectedRoles[id])) this.selectedRoles[id] = defaultMaterialRole(asset);
        }
      }
      this.updateViews();
    } catch (error) { if (this.active && this.current(owner) && version === this.loadVersion) this.setData({ error: message(error) }); }
    finally { if (this.active && this.current(owner) && version === this.loadVersion) this.setData({ loading: false }); }
  },
  updateViews() {
    const filtered=filterAssets(this.allAssets,this.data.category,this.data.search);
    const signature=JSON.stringify([this.owner,this.loadVersion,this.data.category,this.data.search,filtered.map(asset=>asset.id)]);
    const changed=signature!==this.thumbnailSignature;
    if(changed){this.invalidateThumbnails();this.thumbnailSignature=signature;}
    const assets = filtered.map(asset => {
      const category = assetCategory(asset), role = this.selectedRoles[asset.id] || defaultMaterialRole(asset);
      const roleIndex = Math.max(0, imageRoles.indexOf(role));
      return { ...asset, category, categoryLabel: categoryLabels[category], sizeLabel: formatAssetSize(asset.size),
        localUrl: this.localMedia.get(asset.id) || '',thumbnailState:this.thumbnailState(asset.id), selected: this.selectedIds.includes(asset.id), roleIndex,
        roleLabel: category === 'audio' ? '音频参考' : category === 'video' ? '视频参考' : roleLabels[roleIndex] };
    });
    this.setData({ assets, total: this.allAssets.filter(asset => !asset.archived).length, selectedCount: this.selectedIds.length });
    if(changed&&this.active&&this.current(this.owner))this.observeThumbnails();
  },
  invalidateThumbnails(){
    this.thumbnailEpoch++;this.thumbnailSignature='';
    try{this.thumbnailObserver?.disconnect();}catch{/* A disappearing view still invalidates all callbacks below. */}
    this.thumbnailObserver=undefined;this.thumbnailQueue=[];this.thumbnailQueued.clear();this.thumbnailVisible.clear();this.thumbnailFallback=false;this.thumbnailFallbackOffset=0;
    // Outstanding downloads retain their slots until their promises settle.
  },
  thumbnailCurrent(request:ThumbnailRequest):boolean{return this.active&&!this.disposed&&this.current(request.owner)&&request.owner===this.owner&&request.ownerVersion===this.thumbnailOwnerVersion&&request.epoch===this.thumbnailEpoch&&request.version===this.loadVersion;},
  thumbnailState(id:string):AssetView['thumbnailState']{
    if(this.localMedia.has(id))return 'ready';
    if(this.thumbnailFailed.has(id))return 'failed';
    const pending=this.thumbnailBusy.get(id);
    return this.thumbnailVisible.has(id)&&(this.thumbnailQueued.has(id)||pending?.epoch===this.thumbnailEpoch&&pending.ownerVersion===this.thumbnailOwnerVersion)?'loading':'idle';
  },
  refreshThumbnailViews(){if(!this.active||this.disposed)return;this.setData({assets:this.data.assets.map(asset=>({...asset,localUrl:this.localMedia.get(asset.id)||'',thumbnailState:this.thumbnailState(asset.id)}))});},
  observeThumbnails(){
    const request={id:'',owner:this.owner,epoch:this.thumbnailEpoch,version:this.loadVersion,ownerVersion:this.thumbnailOwnerVersion};
    const observe=()=>{
      if(!this.thumbnailCurrent(request)||!this.data.assets.some(asset=>asset.category==='image'))return;
      let observer:NativeIntersectionObserver|undefined;
      try{
        if(!wx.createIntersectionObserver)throw new Error('observer unavailable');
        observer=wx.createIntersectionObserver(this,{observeAll:true});this.thumbnailObserver=observer;
        observer.relativeToViewport({bottom:180}).observe('.thumbnail-target',entry=>{
          const id=entry.dataset?.id;if(!this.thumbnailCurrent(request)||typeof id!=='string')return;
          if(entry.intersectionRatio>0){this.thumbnailVisible.add(id);this.queueThumbnail(id,request);}
          else{this.thumbnailVisible.delete(id);this.thumbnailQueue=this.thumbnailQueue.filter(item=>item.id!==id);this.thumbnailQueued.delete(id);this.refreshThumbnailViews();}
        });
      }catch{
        try{observer?.disconnect();}catch{/* Fall back to bounded, explicit batches. */}
        if(!this.thumbnailCurrent(request))return;
        this.thumbnailObserver=undefined;this.thumbnailEpoch++;this.thumbnailQueue=[];this.thumbnailQueued.clear();this.thumbnailVisible.clear();this.thumbnailFallback=true;this.thumbnailFallbackOffset=0;this.moreFallbackThumbnails();
      }
    };
    if(typeof wx.nextTick==='function')wx.nextTick(observe);else observe();
  },
  moreFallbackThumbnails(){
    if(!this.thumbnailFallback||!this.active||this.disposed)return;
    const batch=this.data.assets.slice(this.thumbnailFallbackOffset,this.thumbnailFallbackOffset+6);this.thumbnailFallbackOffset+=batch.length;
    const request={id:'',owner:this.owner,epoch:this.thumbnailEpoch,version:this.loadVersion,ownerVersion:this.thumbnailOwnerVersion};
    for(const asset of batch)if(asset.category==='image'){this.thumbnailVisible.add(asset.id);this.queueThumbnail(asset.id,request);}
  },
  queueThumbnail(id:string,context:ThumbnailRequest,refresh=false){
    if(!this.thumbnailCurrent(context))return;
    const asset=this.allAssets.find(asset=>asset.id===id&&!asset.archived&&assetCategory(asset)==='image');
    if(!asset||!this.data.assets.some(asset=>asset.id===id))return;
    if(refresh){this.thumbnailVisible.add(id);this.localMedia.delete(id);this.thumbnailFailed.delete(id);this.thumbnailRefresh.add(id);}
    if(!this.thumbnailVisible.has(id)||this.localMedia.has(id)||this.thumbnailQueued.has(id))return;
    if(this.thumbnailFailed.has(id)){this.refreshThumbnailViews();return;}
    const busy=this.thumbnailBusy.get(id);if(busy?.epoch===this.thumbnailEpoch&&busy.ownerVersion===this.thumbnailOwnerVersion)return;
    this.thumbnailQueue.push({...context,id});this.thumbnailQueued.add(id);this.refreshThumbnailViews();this.pumpThumbnails();
  },
  pumpThumbnails(){
    while(this.thumbnailInFlight<2&&this.thumbnailQueue.length){
      const index=this.thumbnailQueue.findIndex(request=>!this.thumbnailBusy.has(request.id));if(index<0)return;
      const request=this.thumbnailQueue.splice(index,1)[0];this.thumbnailQueued.delete(request.id);
      const asset=this.allAssets.find(asset=>asset.id===request.id&&!asset.archived&&assetCategory(asset)==='image');
      if(!this.thumbnailCurrent(request)||!this.thumbnailVisible.has(request.id)||!asset||!this.data.assets.some(asset=>asset.id===request.id)||this.localMedia.has(request.id)||this.thumbnailFailed.has(request.id)){if(this.thumbnailCurrent(request))this.refreshThumbnailViews();continue;}
      this.thumbnailBusy.set(request.id,request);this.thumbnailInFlight++;
      const refresh=this.thumbnailRefresh.delete(request.id);void this.loadThumbnail(asset,request,refresh);
    }
  },
  async loadThumbnail(asset:Asset,request:ThumbnailRequest,refresh:boolean){
    try{
      const path=await getWorkspace().media(asset,refresh?{refresh:true}:undefined);
      if(!this.thumbnailCurrent(request)||!this.thumbnailVisible.has(request.id)||!this.allAssets.some(asset=>asset.id===request.id&&!asset.archived)||!this.data.assets.some(asset=>asset.id===request.id))return;
      this.localMedia.set(request.id,path);this.thumbnailFailed.delete(request.id);this.refreshThumbnailViews();
    }catch{
      // Preserve the failed attempt across filtering/hiding within this identity,
      // without delivering a late callback to another view or account.
      if(!this.disposed&&this.current(request.owner)&&request.owner===this.owner&&request.ownerVersion===this.thumbnailOwnerVersion&&this.allAssets.some(asset=>asset.id===request.id&&!asset.archived))this.thumbnailFailed.add(request.id);
      if(this.thumbnailCurrent(request))this.refreshThumbnailViews();
    }finally{
      if(this.thumbnailBusy.get(request.id)===request)this.thumbnailBusy.delete(request.id);
      this.thumbnailInFlight--;if(this.active&&!this.disposed)this.pumpThumbnails();
    }
  },
  thumbnailError(event:TapEvent){
    const {id,src}=event.currentTarget.dataset;
    if(!this.active||!this.current(this.owner)||!this.data.assets.some(asset=>asset.id===id&&asset.category==='image'))return;
    if(src&&src!==this.localMedia.get(id))return;
    this.localMedia.delete(id);this.thumbnailFailed.add(id);this.refreshThumbnailViews();
  },
  retryThumbnail(event:TapEvent){
    this.queueThumbnail(event.currentTarget.dataset.id,{id:'',owner:this.owner,epoch:this.thumbnailEpoch,version:this.loadVersion,ownerVersion:this.thumbnailOwnerVersion},true);
  },
  changeSearch(event: InputEvent) { this.setData({ search: event.detail.value }); this.updateViews(); },
  changeCategory(event: TapEvent) {
    const value = event.currentTarget.dataset.category;
    if (!['all', 'image', 'video', 'audio'].includes(value)) return;
    this.setData({ category: value }); this.updateViews();
  },
  toggleAsset(event: TapEvent) {
    if (!this.data.selectMode) { void this.previewAsset(event); return; }
    const asset = this.allAssets.find(item => item.id === event.currentTarget.dataset.id && !item.archived); if (!asset) return;
    if (this.selectedIds.includes(asset.id)) { this.selectedIds = this.selectedIds.filter(id => id !== asset.id); delete this.selectedRoles[asset.id]; }
    else { this.selectedIds.push(asset.id); this.selectedRoles[asset.id] = defaultMaterialRole(asset); }
    this.updateViews();
  },
  changeRole(event: PickerEvent) {
    const id = event.currentTarget.dataset.id, index = Number(event.detail.value);
    if (!this.selectedIds.includes(id) || !imageRoles[index]) return;
    const asset = this.allAssets.find(item => item.id === id); if (!asset || assetCategory(asset) !== 'image') return;
    this.selectedRoles[id] = imageRoles[index]; this.updateViews();
  },
  confirmSelection() {
    const state = getAuth().snapshot(); if (!state.authenticated || this.data.uploading || this.data.busyId) return;
    try {
      writeAssetSelection(wx, state.ownerId, { assetIds: this.selectedIds, assetRoles: this.selectedRoles });
      wx.navigateBack({ delta: 1 });
    } catch (error) { this.setData({ error: message(error) }); }
  },
  uploadImage() { this.chooseUpload('image'); },
  uploadVideo() { this.chooseUpload('video'); },
  chooseUpload(category: 'image' | 'video') {
    const state = getAuth().snapshot(); if (!state.authenticated || this.data.uploading || this.data.busyId) return;
    const owner = state.ownerId;
    wx.chooseMedia({ count: 1, mediaType: [category], sourceType: ['album'],
      success: result => { if (this.current(owner) && result.tempFiles[0]) void this.uploadFile(result.tempFiles[0], category, owner); },
      fail: error => { if (this.current(owner) && !/cancel/i.test(error.errMsg || '')) this.setData({ error: '未能打开相册，请检查微信授权后重试' }); },
    });
  },
  async uploadFile(file: NativeMediaFile, category: 'image' | 'video', owner: string) {
    if (!this.current(owner) || this.data.uploading) return;
    try { validateNativeUpload(file, category); } catch (error) { this.setData({ error: message(error) }); return; }
    const operation = ++this.operationVersion;
    const kind = category === 'video' ? 'reference' : 'image';
    const metadata: Record<string, unknown> = {};
    for (const key of ['duration', 'width', 'height'] as const) if (typeof file[key] === 'number' && file[key]! > 0) metadata[key] = file[key];
    this.setData({ uploading: true, uploadProgress: 0, error: '' });
    try {
      const asset = await getWorkspace().upload(file.tempFilePath, kind, metadata, progress => {
        if (this.current(owner) && operation === this.operationVersion) this.setData({ uploadProgress: progress });
      });
      if (!this.current(owner) || operation !== this.operationVersion) return;
      this.allAssets = [asset, ...this.allAssets.filter(item => item.id !== asset.id)];
      if(category==='image'&&assetCategory(asset)==='image')this.localMedia.set(asset.id,file.tempFilePath);
      if (this.data.selectMode && !this.selectedIds.includes(asset.id)) { this.selectedIds.push(asset.id); this.selectedRoles[asset.id] = defaultMaterialRole(asset); }
      this.updateViews(); wx.showToast({ title: '素材已上传', icon: 'success' });
    } catch (error) { if (this.current(owner) && operation === this.operationVersion) this.setData({ error: message(error) }); }
    finally { if (this.current(owner) && operation === this.operationVersion) this.setData({ uploading: false }); }
  },
  editRegion(event:TapEvent){const id=event.currentTarget.dataset.id;if(this.data.selectMode||this.data.busyId||this.data.uploading)return;if(this.allAssets.some(asset=>asset.id===id&&!asset.archived&&asset.mime.startsWith('image/')))wx.navigateTo({url:'/pages/region/region?sourceId='+id});},
  async previewAsset(event: TapEvent) {
    const asset = this.allAssets.find(item => item.id === event.currentTarget.dataset.id && !item.archived);
    if (!asset || this.data.busyId || !getAuth().snapshot().authenticated) return;
    const owner = getAuth().snapshot().ownerId, operation = ++this.operationVersion,visit=this.loadVersion;
    this.setData({ busyId: asset.id, error: '' });
    try {
      const localUrl = await getWorkspace().media(asset,this.thumbnailFailed.has(asset.id)?{refresh:true}:undefined);
      if (!this.current(owner) || operation !== this.operationVersion || visit!==this.loadVersion || !this.active) return;
      this.localMedia.set(asset.id, localUrl);this.thumbnailFailed.delete(asset.id);this.thumbnailRefresh.delete(asset.id);this.updateViews();
      const category = assetCategory(asset);
      if (category === 'image') wx.previewImage({ current: localUrl, urls: [localUrl] });
      else if (category === 'video' || category === 'audio') this.showPreview({ id: asset.id, name: asset.name, category, localUrl });
      else this.setData({ error: '此文件暂不支持小程序内预览' });
    } catch (error) { if (this.current(owner) && operation === this.operationVersion && visit===this.loadVersion && this.active) this.setData({ error: message(error) }); }
    finally { if (this.current(owner) && operation === this.operationVersion) this.setData({ busyId: '' }); }
  },
  closePreview() {this.setData({preview:null});this.previewPresence().hide();},
  stopPropagation() {},
  async saveAsset(event: TapEvent) {
    const asset = this.allAssets.find(item => item.id === event.currentTarget.dataset.id && !item.archived);
    if (!asset || this.data.busyId || !getAuth().snapshot().authenticated) return;
    const owner = getAuth().snapshot().ownerId, operation = ++this.operationVersion;
    this.setData({ busyId: asset.id, error: '' });
    try { await getWorkspace().saveToAlbum(asset); if (this.current(owner) && operation === this.operationVersion) wx.showToast({ title: '已保存到相册', icon: 'success' }); }
    catch (error) { if (this.current(owner) && operation === this.operationVersion) this.setData({ error: message(error) }); }
    finally { if (this.current(owner) && operation === this.operationVersion) this.setData({ busyId: '' }); }
  },
  async renameAsset(event: TapEvent) {
    const asset = this.allAssets.find(item => item.id === event.currentTarget.dataset.id && !item.archived);
    if (!asset || this.data.busyId || this.data.uploading || !getAuth().snapshot().authenticated) return;
    const owner = getAuth().snapshot().ownerId, operation = ++this.operationVersion;
    this.setData({ busyId: asset.id, error: '' });
    try {
      const result = await modal({ title: '重命名素材', content: asset.name, editable: true, placeholderText: '输入素材名称', confirmText: '保存' });
      if (!this.current(owner) || operation !== this.operationVersion || !result.confirm) return;
      const name = (result.content || '').trim();
      if (!name || name.length > 250) throw new Error('请输入1至250字的素材名称');
      const updated = await getWorkspace().updateAsset(asset.id, { name });
      if (!this.current(owner) || operation !== this.operationVersion) return;
      this.allAssets = this.allAssets.map(item => item.id === asset.id ? updated : item); this.updateViews();
      wx.showToast({ title: '名称已保存', icon: 'success' });
    } catch (error) { if (this.current(owner) && operation === this.operationVersion) this.setData({ error: message(error) }); }
    finally { if (this.current(owner) && operation === this.operationVersion) this.setData({ busyId: '' }); }
  },
  async archiveAsset(event: TapEvent) {
    const asset = this.allAssets.find(item => item.id === event.currentTarget.dataset.id && !item.archived);
    if (!asset || this.data.busyId || this.data.uploading || !getAuth().snapshot().authenticated) return;
    const owner = getAuth().snapshot().ownerId, operation = ++this.operationVersion;
    this.setData({ busyId: asset.id, error: '' });
    try {
      const result = await modal({ title: '归档素材', content: `将“${asset.name}”移出当前素材列表？已提交的历史任务仍保留原记录。`, confirmText: '归档' });
      if (!this.current(owner) || operation !== this.operationVersion || !result.confirm) return;
      await getWorkspace().updateAsset(asset.id, { archived: true });
      if (!this.current(owner) || operation !== this.operationVersion) return;
      this.allAssets = this.allAssets.map(item => item.id === asset.id ? { ...item, archived: true } : item);
      this.selectedIds = this.selectedIds.filter(id => id !== asset.id); delete this.selectedRoles[asset.id]; this.updateViews();
      wx.showToast({ title: '素材已归档', icon: 'success' });
    } catch (error) { if (this.current(owner) && operation === this.operationVersion) this.setData({ error: message(error) }); }
    finally { if (this.current(owner) && operation === this.operationVersion) this.setData({ busyId: '' }); }
  },
});

}
