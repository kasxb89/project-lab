export const CLONE_MODES = Object.freeze([
  Object.freeze({value:'深度复刻',name:'深度复刻',description:'参考动作轮廓，替换人物、商品或背景',icon:'/source/clone-mode-deep.png',available:true}),
  Object.freeze({value:'分镜复刻',name:'分镜复刻',description:'参考原片分镜与节奏，用你的素材重新演绎',icon:'/source/clone-mode-storyboard.png',available:true}),
  Object.freeze({value:'元素替换',name:'人物替换',description:'上传原视频和新主人公照片，保留场景、动作与运镜',icon:'/source/clone-mode-replace.png',available:true}),
]);
export function cloneMode(skill){return CLONE_MODES.find(mode=>mode.value===skill)||CLONE_MODES[0];}
export function cloneModeIssue(skill){const mode=cloneMode(skill);return mode.available?undefined:mode.unavailableReason;}
export function cloneModeChange(value){
  const mode=CLONE_MODES.find(item=>item.value===value);
  if(!mode?.available)return undefined;
  return {skill:mode.value,director:false,autoDirector:false,directorPlan:undefined,directorTaskId:undefined};
}
export function cloneRequestPrompt(skill,prompt=''){
  const mode=cloneMode(skill);
  if(!mode.available)return prompt;
  if(mode.value==='元素替换')return ['【复刻方式：人物替换】','将@视频1中的主人公替换为@图1中的人物，@图1只定义脸部、发型、眼镜等身份外观，不作为服装或背景要求。未明确要求换装时保留原视频服装；明确要求换装时，按用户指定或已确认的新设计执行。保留原视频的场景、背景、道具、光照、主人公的动作、姿态、运动轨迹、镜头运动、景别、构图和剪辑节奏。用户明确要求清除叠加的字幕、水印、Logo等标识时，按要求清除指定标识；未要求时不主动删除。除指定主人公、已明确要求的换装和标识清除外，其他人物与画面元素保持不变。不新增场景、镜头、字幕、水印或片尾，不自行裁短输入片段。','若画面中有多个人，只替换用户补充说明指定的主人公；未指定且无法唯一辨认时，不擅自改变其他人物。','用户补充说明：',prompt.trim()?prompt:'替换原视频中的主要人物。'].join('\n');
  const direction=mode.value==='分镜复刻'
    ?'参考已提供原视频中可观察的镜头顺序、景别变化、分镜组织和节奏，用所选人物、商品、背景与声音素材重新演绎。保持前后镜头与主体的连贯性。'
    :'参考已提供原视频中可观察的动作轮廓、主体运动与镜头运动，按用户所选人物、商品和背景素材重新生成。优先保持主体动作及整体节奏连贯。';
  return [`【复刻方式：${mode.name}】`,direction,'这里只指定生成方向，不代表已经完成自动逐镜分析。不能将未确认的原片对白、商品事实或人物身份写成既定事实；需要逐镜审核时使用单独的分镜审核工作台。','用户补充说明：',prompt.trim()?prompt:'无额外要求。'].join('\n');
}

/** All limits use UTF-16 string length, matching the task validator and textarea. */
export function clonePromptBudget(skill,limit,prompt=''){
  if(!Number.isSafeInteger(limit)||limit<1||typeof prompt!=='string')return {limit:0,inputMaxLength:0,overhead:0,compiledLength:0,remaining:0,excess:0,error:'当前模型提示词上限无法确认，请重新选择模型。'};
  // The empty draft substitutes a real sentence. It is not part of the fixed
  // prefix for a nonempty user input, so measuring compile('') would over-deduct.
  const overhead=cloneRequestPrompt(skill,'X').length-1,inputMaxLength=Math.max(0,limit-overhead),compiledLength=cloneRequestPrompt(skill,prompt).length;
  const excess=Math.max(0,prompt.length-inputMaxLength),remaining=Math.max(0,inputMaxLength-prompt.length);
  const error=compiledLength>limit||excess>0?'补充说明与复刻方式合计超过当前模型提示词上限，请缩短说明后再提交。':undefined;
  return {limit,inputMaxLength,overhead,compiledLength,remaining,excess,...(error?{error}:{})};
}
