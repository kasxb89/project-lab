const {readAssetSelection, writeAssetSelection, clearAssetSelection,
  defaultMaterialRole, filterAssets} = require('../../lib/asset-selection.js');

const owner = 'demo';
const assets = [
  {id:'cover', name:'封面静物', kind:'product', mime:'image/png'},
  {id:'street', name:'街景', kind:'background', mime:'image/jpeg'},
  {id:'camera', name:'推镜参考', kind:'video', mime:'video/mp4'},
  {id:'voice', name:'画外音', kind:'audio', mime:'audio/wav'}
];

Page({
  data: {rows:[], chosen:[], count:0, query:''},
  onShow() {
    this.setData({chosen:readAssetSelection(wx, owner).assetIds}, () => this.refresh());
  },
  refresh() {
    const {query, chosen} = this.data;
    const rows = filterAssets(assets, 'all', query).map(a => ({
      ...a, role:defaultMaterialRole(a), picked:chosen.includes(a.id)
    }));
    this.setData({rows, count:chosen.length});
  },
  search(e) { this.setData({query:e.detail.value}, () => this.refresh()); },
  toggle(e) {
    const id = e.currentTarget.dataset.id;
    const prev = this.data.chosen;
    const chosen = prev.includes(id) ? prev.filter(item => item !== id) : prev.concat(id);
    this.setData({chosen}, () => this.refresh());
  },
  confirm() {
    const assetRoles = {};
    for (const asset of assets) assetRoles[asset.id] = defaultMaterialRole(asset);
    writeAssetSelection(wx, owner, {assetIds:this.data.chosen, assetRoles});
    wx.showToast({title:'已保存在本机'});
  },
  clear() {
    clearAssetSelection(wx, owner);
    this.setData({chosen:[], query:''}, () => this.refresh());
  }
});
