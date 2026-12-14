const PURPOSES={product:'商品外观参考',person:'人物身份参考',background:'场景与背景参考',reference:'画面与动作参考',audio:'声音参考'};
const mediaType=asset=>asset.mime?.startsWith('audio/')?'声音':asset.mime?.startsWith('video/')?'视频':'图片';

// This is a presentation of the saved plan. It does not rewrite the approved
// plan, original instruction, asset bindings, or the generation fingerprint.
export function appliedDirectorDocument(plan,assets,selected=[],assetRoles={}) {
 const counts={},references=selected.map(id=>assets.find(asset=>asset.id===id&&!asset.archived)).filter(Boolean).map(asset=>{const type=mediaType(asset);counts[type]=(counts[type]||0)+1;return {id:asset.id,label:type+counts[type],name:asset.name};});
 const refById=new Map(references.map(ref=>[ref.id,ref])),label=id=>refById.get(id)?.label||assets.find(asset=>asset.id===id)?.name||id;
 const blocks=[],heading=text=>blocks.push({type:'heading',text}),paragraph=text=>{if(typeof text==='string'&&text.trim())blocks.push({type:'paragraph',text});};
 heading('剧情概述');paragraph(plan.summary);if(plan.title)paragraph('片名：'+plan.title);
 if(plan.audience)paragraph('目标人群：'+plan.audience);if(plan.storyGoal)paragraph('创作目标：'+plan.storyGoal);
 if(references.length){heading('素材与职责');for(const ref of references){const appearances=(plan.scenes||[]).flatMap((scene,index)=>scene.assetIds?.includes(ref.id)?[index+1]:[]);paragraph('• '+ref.label+'：'+(PURPOSES[assetRoles[ref.id]]||'已选择的参考素材')+(appearances.length?'；用于镜头 '+appearances.join('、'):plan.audioAssetIds?.includes(ref.id)?'；全局声音参考':'')+'。');}}
 if(plan.subjects?.length){heading('主体与全片设定');heading('主体与素材关系');for(const subject of plan.subjects)paragraph(subject.title+'：'+subject.description+((subject.assetIds||[]).length?'（参考：'+subject.assetIds.map(label).join('、')+'）':''));}
 if(plan.visualStyle||plan.continuity||plan.constraints){heading('全片保持');if(plan.continuity)paragraph('场景连续性：'+plan.continuity);if(plan.visualStyle)paragraph('光影与色调：'+plan.visualStyle);if(plan.constraints)paragraph('保持与禁止：'+plan.constraints);}
 heading('镜头时间轴');for(const [index,scene]of(plan.scenes||[]).entries()){
  heading('镜头'+(index+1)+'｜'+scene.start+'–'+scene.end+'s｜'+scene.title);
  if(scene.assetIds?.length)paragraph('参考素材：'+scene.assetIds.filter(id=>!scene.supportingAssetIds?.includes(id)).map(label).join('、'));
  if(scene.supportingAssetIds?.length)paragraph('辅助参考：'+scene.supportingAssetIds.map(label).join('、')+'；仅校对原稿指定的服装、陈设与环境，不新增人物、动作或台词。');
  paragraph('画面与动作：'+scene.description);paragraph('镜头：'+scene.camera);
  if(scene.speaker)paragraph('说话者：'+scene.speaker);paragraph('台词：'+(scene.dialogue||'无对白'));
  if(scene.prompt&&scene.prompt!==scene.description)paragraph('执行说明：'+scene.prompt);
  if(scene.beat)paragraph('叙事节点：'+scene.beat);if(scene.subjectIds?.length)paragraph('稳定主体：'+scene.subjectIds.map(id=>plan.subjects?.find(subject=>subject.id===id)?.title||id).join('、'));
  if(scene.purpose)paragraph('叙事目的：'+scene.purpose);if(scene.continuityIn)paragraph('入镜状态：'+scene.continuityIn);if(scene.continuityOut)paragraph('出镜衔接：'+scene.continuityOut);
  if(scene.sound)paragraph('环境音与动作音：'+scene.sound);if(scene.music)paragraph('背景音乐：'+scene.music);
 }
 if(plan.audioDirections||plan.audioAssetIds?.length){heading('声音设计');paragraph(plan.audioDirections);if(plan.audioAssetIds?.length)paragraph('声音参考：'+plan.audioAssetIds.map(label).join('、'));}
 if(plan.cta){heading('收尾引导');paragraph(plan.cta);}
 if(plan.notes?.length){heading('待核对');for(const note of plan.notes)paragraph('• '+note);}
 return {blocks,references,text:blocks.map(block=>block.text).join('\n')};
}

export function editVisibleVideoPrompt(prompt) {
 return {prompt,directorPlan:undefined,autoDirector:false};
}
