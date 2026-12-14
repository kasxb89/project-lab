const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
const ids=value=>Array.isArray(value)?[...new Set(value.filter(uuid))].slice(0,50):[];
export function agentComposerDraft(value={}) {
  const assetIds=ids(value.assetIds),roleAssetIds={};
  if(value.roleAssetIds&&typeof value.roleAssetIds==='object')for(const [roleId,images] of Object.entries(value.roleAssetIds)){
    const selected=ids(images);
    if(uuid(roleId)&&selected.length&&selected.every(id=>assetIds.includes(id)))roleAssetIds[roleId]=selected;
  }
  return {version:1,prompt:typeof value.prompt==='string'?value.prompt.slice(0,12000):'',assetIds,roleAssetIds};
}
export function readAgentComposerDraft(raw) {
  if(!raw)return agentComposerDraft();
  try{const parsed=JSON.parse(raw);return agentComposerDraft(typeof parsed==='string'?{prompt:parsed}:parsed&&typeof parsed==='object'?parsed:{prompt:raw});}
  catch{return agentComposerDraft({prompt:raw});}
}
export function validateAgentComposerDraft(value,assets,roles) {
  const draft=agentComposerDraft(value),validAssets=new Set(assets.filter(asset=>!asset.archived&&/^(image|video|audio)\//.test(asset.mime||'')).map(asset=>asset.id));
  const assetIds=draft.assetIds.filter(id=>validAssets.has(id)),roleAssetIds={};
  for(const [roleId,snapshot] of Object.entries(draft.roleAssetIds)){
    const role=roles.find(item=>item.id===roleId&&!item.archived&&item.data?.authorized===true),images=ids(role?.data?.imageIds);
    if(images.length&&images.length===snapshot.length&&images.every(id=>snapshot.includes(id)&&assetIds.includes(id)))roleAssetIds[roleId]=images;
  }
  return {draft:{...draft,assetIds,roleAssetIds},removedAssets:draft.assetIds.length-assetIds.length,removedRoles:Object.keys(draft.roleAssetIds).length-Object.keys(roleAssetIds).length};
}
