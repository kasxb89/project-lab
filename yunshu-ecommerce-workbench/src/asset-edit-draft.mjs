export function assetEditDraft(asset) {
  const filename=String(asset.name||''),dot=filename.lastIndexOf('.');
  const hasExtension=dot>0&&dot<filename.length-1;
  return {id:asset.id,name:hasExtension?filename.slice(0,dot):filename,extension:hasExtension?filename.slice(dot):'',libraryId:asset.libraryId||''};
}
export function assetEditPatch(draft,libraries=[]) {
  const name=draft.name.trim();
  if(!name)throw new Error('请填写资产名称');
  if(/[\\/\u0000-\u001f\u007f]/.test(name))throw new Error('资产名称不能包含路径或控制字符');
  if((name+draft.extension).length>250)throw new Error('资产名称过长，请缩短后保存');
  if(draft.libraryId&&!libraries.some(library=>library.id===draft.libraryId&&!library.archived))throw new Error('资产库已不可用，请重新选择');
  return {name:name+draft.extension,libraryId:draft.libraryId||null};
}
export function assetDownloadUrl(asset) {
  const url=/^[a-f0-9-]{36}$/i.test(asset.id)?'/api/assets/'+asset.id+'/file':asset.url;
  return url+(url.includes('?')?'&':'?')+'download=1';
}

/** A refresh started before an edit must not restore the old name or library. */
export function createAssetRefreshState() {
  let sequence=0,revision=0;
  const changes=new Map();
  return {
    begin(){return {sequence:++sequence,revision};},
    record(asset){changes.set(asset.id,{revision:++revision,asset});},
    merge(token,assets){
      if(token.sequence!==sequence)return null;
      return assets.map(asset=>{const changed=changes.get(asset.id);return changed&&changed.revision>token.revision?changed.asset:asset;});
    },
  };
}
