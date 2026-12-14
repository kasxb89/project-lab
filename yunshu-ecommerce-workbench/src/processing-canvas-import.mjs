/** Restore every ordered canvas video input; duplicates are separate timeline clips. */
export function canvasEditorImport(query,assets,newId=()=>crypto.randomUUID()) {
  let ids;
  if(query.has('assetIds')) {
    try{ids=JSON.parse(query.get('assetIds'));}catch{throw new Error('画布剪辑素材参数无效，请返回画布重新打开');}
    if(!Array.isArray(ids)||!ids.length||ids.length>30||ids.some(id=>typeof id!=='string'||!id||id.length>160))throw new Error('画布剪辑需提供1–30个有序视频素材');
  } else if(query.get('assetId')) ids=[query.get('assetId')]; else return null;
  const selected=ids.map(id=>assets.find(asset=>asset.id===id&&!asset.archived&&asset.mime?.startsWith('video/')));
  if(selected.some(asset=>!asset))throw new Error('画布引用视频已缺失或归档，请返回画布重新选择');
  if(selected.some(asset=>!Number.isFinite(asset.duration)||asset.duration<=0||asset.duration>300))throw new Error('某个画布视频缺少有效时长，请重新读取素材');
  if(selected.reduce((sum,asset)=>sum+asset.duration,0)>300.001)throw new Error('剪辑成片总时长不能超过300秒');
  return {sourceId:selected[0].id,clips:selected.map(asset=>({uid:newId(),id:asset.id,start:0,end:asset.duration,speed:1,volume:1}))};
}
