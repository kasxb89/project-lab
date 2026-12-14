// Validate the complete task selection before committing a picker confirmation.
// A task purpose never changes an asset's library classification.
export function mergeCreationPickerSelection({selected,assetRoles,roleIds,chosen,chosenRoleIds=[],assets,roles,purpose,accept,maxMaterials,limits,director=false,replaceId}) {
 const kind=asset=>asset.mime?.startsWith('audio/')?'audio':asset.mime?.startsWith('video/')?'video':'image';
 const expected=accept||(purpose==='audio'?'audio':purpose==='reference'?'video':'image');
 const available=new Map(assets.filter(asset=>!asset.archived).map(asset=>[asset.id,asset]));
 const picked=[...new Set(chosen.map(asset=>asset.id))];
 for(const id of picked){const asset=available.get(id);if(!asset||kind(asset)!==expected)throw new Error('素材已失效或类型不适用，请重新选择。');}
 if(replaceId&&(!selected.includes(replaceId)||!available.has(replaceId)))throw new Error('待替换素材已变化，请重新打开素材选择器。');
 if(replaceId&&(picked.length!==1||kind(available.get(replaceId))!==expected))throw new Error('请选择一项同类型素材进行替换。');
 if(replaceId&&picked[0]!==replaceId&&selected.includes(picked[0]))throw new Error('该素材已在当前任务中，请选择另一项素材。');
 const next=replaceId?selected.map(id=>id===replaceId?picked[0]:id):[...new Set([...selected.filter(id=>assetRoles[id]!==purpose),...picked])];
 if(next.some(id=>!available.has(id)))throw new Error('现有素材已失效，请移除后重新选择。');
 const counts=type=>next.filter(id=>kind(available.get(id))===type).length;
 if(next.length>maxMaterials||!director&&(counts('image')>limits.maxImages||counts('video')>limits.maxVideos||counts('audio')>limits.maxAudio))throw new Error(director?'编导素材最多 50 项。':`当前模型最多使用 ${limits.maxImages} 张图片、${limits.maxVideos} 段视频、${limits.maxAudio} 段音频。`);
 const nextPurposes=Object.fromEntries(next.map(id=>[id,picked.includes(id)?replaceId?assetRoles[replaceId]||purpose:purpose:assetRoles[id]]));
 const retainedRoles=[];
 for(const id of [...new Set([...roleIds,...chosenRoleIds])]){
  const role=roles.find(item=>item.id===id&&!item.archived&&item.data.authorized===true);
  const images=role&&Array.isArray(role.data.imageIds)?role.data.imageIds.filter(Boolean):[];
  const valid=images.length>0&&images.every(imageId=>next.includes(imageId)&&kind(available.get(imageId))==='image');
  if(chosenRoleIds.includes(id)&&!valid)throw new Error('角色图片或授权已变化，请重新选择当前角色。');
  if(valid){retainedRoles.push(id);for(const imageId of images)nextPurposes[imageId]='person';}
 }
 if(retainedRoles.length>10)throw new Error('每个任务最多选择 10 个角色。');
 return {selected:next,assetRoles:nextPurposes,roleIds:retainedRoles};
}
