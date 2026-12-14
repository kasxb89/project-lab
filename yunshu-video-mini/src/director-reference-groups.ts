import type { Asset } from './asset-selection';

interface DirectorPlan {
  scenes: Array<{
    start: number;
    end: number;
    dialogue: string;
    assetIds: string[];
    subjectIds?: string[];
  }>;
  subjects?: Array<{ id: string; assetIds: string[] }>;
  audioAssetIds?: string[];
}

export function directorReferenceGroups(plan:DirectorPlan,draft:{duration:number;audio:boolean},materials:Asset[]):Asset[][] {
  if (!Number.isFinite(draft.duration) || draft.duration <= 0 || draft.duration > 240) throw new Error('请输入 0 到 240 秒之间的有效时长');
  const spoken=draft.audio?plan.scenes.filter(scene=>scene.dialogue.trim()):[],crossing=(end:number)=>spoken.find(scene=>scene.start<end-0.000001&&scene.end>end+0.000001);
  let ranges=Array.from({length:Math.ceil(draft.duration/15)},(_,index)=>({start:index*15,end:Math.min(draft.duration,(index+1)*15)}));
  if(spoken.length&&ranges.some(range=>crossing(range.end))){
    const cut=(preferEnds:boolean)=>{const result:{start:number;end:number}[]=[];let start=0;while(start<draft.duration-0.000001){const limit=Math.min(draft.duration,start+15),cuts=preferEnds?plan.scenes.filter(scene=>scene.end>start+0.000001&&scene.end<=limit+0.000001).map(scene=>scene.end):[];let end=cuts.length?Math.min(limit,cuts[cuts.length-1]):limit;const line=crossing(end);if(line)end=line.start;if(end<=start+0.000001)throw new Error('原确认对白不能完整放入15秒请求；原稿已保留，请核对镜头，不会自动删台词');result.push({start,end});start=end;}return result;};
    ranges=cut(true);if(ranges.length>16)ranges=cut(false);
  }
  if(ranges.length>16)throw new Error('原导演稿需要超过16段，当前模型不支持；原稿与目标已保留');
  return ranges.map(range=>{const scenes=plan.scenes.filter(scene=>scene.end>range.start+0.000001&&scene.start<range.end-0.000001),subjects=new Set(scenes.flatMap(scene=>scene.subjectIds||[])),wanted=new Set([...scenes.flatMap(scene=>scene.assetIds),...(draft.audio?plan.audioAssetIds||[]:[]),...(plan.subjects||[]).filter(subject=>subjects.has(subject.id)).flatMap(subject=>subject.assetIds)]);return materials.filter(asset=>wanted.has(asset.id)&&(draft.audio||!(asset.mime.startsWith('audio/')||asset.kind==='audio'&&asset.mime==='video/webm')));});
}
