import { readFile, writeFile } from 'node:fs/promises';
const cards=JSON.parse(await readFile('public/source/cases.json','utf8'));
const details=JSON.parse(await readFile('research/current/case-details.json','utf8'));
const catalog=JSON.parse(await readFile('public/source/catalog.json','utf8'));
const dimensions=JSON.parse(await readFile('research/current/cover-dimensions.json','utf8'));
const previews=JSON.parse(await readFile('research/current/case-previews.json','utf8'));
const local=url=>catalog.find(a=>a.url===url||a.url.split('?')[0]===url?.split('?')[0])?.path||url;
for(const card of cards){
  const detail=details.find(c=>c.index===Number(card.id.slice(-2))-1);
  if(!detail)continue;
  const dimension=dimensions[Number(card.id.slice(-2))-1];
  if(dimension)Object.assign(card,{coverWidth:dimension.width,coverHeight:dimension.height,coverRatio:dimension.displayRatio});
  card.prompt=detail.prompt||'';
  card.video=[...new Set((detail.videos||[]).map(v=>v.src).filter(Boolean))][0];
  card.images=(detail.images||[]).filter(i=>i.src).map(i=>({...i,path:local(i.src)}));
  const references=[...new Map(card.images.filter(i=>/\/ref_\d+\./.test(i.src)).map(i=>[i.src.split('?')[0],{...i,src:i.src.split('?')[0]}])).values()];
  card.referenceImages=references.filter(i=>/\.(png|jpe?g|webp)(\?|$)/i.test(i.src));
  card.referenceVideos=references.filter(i=>/\.(mp4|mov|webm)(\?|$)/i.test(i.src));
  card.referenceAudio=references.filter(i=>/\.(mp3|wav|m4a|ogg)(\?|$)/i.test(i.src));
  const before=(detail.text||'').split('参考素材')[0];
  // Adjacent DOM labels have no whitespace, e.g. “720p9:1615秒”.
  // Remove the ratio before reading duration so “16” is not counted as seconds.
  card.ratio=/(?:21:9|16:9|9:16|4:5|3:4|4:3|1:1)/.exec(before)?.[0]||'9:16';
  card.resolution=/(?:1080p|720p|480p|1K|2K|4K)/.exec(before)?.[0]||'768P';
  card.duration=Number(/(\d+)秒/.exec(before.replace(/(?:21:9|16:9|9:16|4:5|3:4|4:3|1:1)/g,''))?.[1]||15);
  card.format=/JPEG/.test(before)?'jpeg':'png';
  card.nodes=(detail.nodes||[]).map(n=>{
    const preview=previews.find(item=>item.id===card.id)?.nodes.find(item=>item.id===n.id);
    const images=[...new Map([...(n.images||[]),...(preview?.images||[])].filter(i=>i.src).map(i=>[i.src,i])).values()];
    const sources=images.filter(i=>i.src?.startsWith('https://')).map(i=>i.src);
    const type=sources.some(src=>/\.(mp4|mov|webm)(\?|$)/i.test(src))?'video':n.type;
    const operation=/隐私保护/.test(n.title)?'face-privacy':/字幕擦除|水印擦除/.test(n.title)?'erase':/^剪辑/.test(n.title)?'editor':undefined;
    const edges=previews.find(item=>item.id===card.id)?.edges||detail.edges||[];
    return {id:n.id,type,title:n.title,text:type==='text'?(n.text||''):'',x:Math.round(n.x*.7),y:Math.round(n.y*.7),prompt:'',assetIds:[],dependencies:[...new Set(edges.filter(e=>e.to===n.id).map(e=>e.from))],settings:{ratio:'9:16',resolution:type==='image'?'2K':'768P',imageResolution:'2k',duration:13,audio:true},operation,exampleWidth:Math.round((preview?.width||320)*.7),exampleHeight:Math.round((preview?.height||n.height||280)*.7),examplePreviewUrl:preview?.posterPath||local(images.find(i=>i.src&&!i.src.startsWith('data:'))?.src),exampleSources:sources,exampleNeedsVideo:type==='video'};
  });
  if(!card.path)card.path=local(card.nodes.find(n=>n.exampleSources?.length)?.exampleSources[0])||'';
}
await writeFile('public/source/cases.json',JSON.stringify(cards,null,2));
console.log(`Saved ${cards.length} public cases; ${cards.filter(c=>c.kind==='canvas').reduce((n,c)=>n+c.nodes.length,0)} canvas nodes`);
