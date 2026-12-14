/** Server asset creation times order outputs; undated legacy outputs retain reverse arrival order. */
export function sortAgentMediaOutputs(assets) {
  return [...assets].reverse().map((asset,index)=>({asset,index,time:Date.parse(asset.createdAt)}))
    .sort((a,b)=>{
      const datedA=Number.isFinite(a.time),datedB=Number.isFinite(b.time);
      return datedA&&datedB?b.time-a.time||a.index-b.index:datedA?-1:datedB?1:a.index-b.index;
    }).map(item=>item.asset);
}
