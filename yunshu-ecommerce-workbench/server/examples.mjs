import { readFile, writeFile, unlink, realpath, stat } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HttpError } from './validation.mjs';
import { MediaFiles } from './providers/media-files.mjs';

const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const imageMime = bytes => bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) ? 'image/png' : bytes[0]===255&&bytes[1]===216 ? 'image/jpeg' : bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP' ? 'image/webp' : undefined;
const mediaKind = url => /\.(mp4|mov|webm)(\?|$)/i.test(url) ? 'reference' : /\.(mp3|wav|m4a|ogg)(\?|$)/i.test(url) ? 'audio' : 'product';
const now = () => new Date().toISOString();
const MAX_BYTES = 100 * 1024 * 1024;
const sourceKey = src => { const url = new URL(src); url.search = ''; url.hash = ''; return url.href; };
const sourceName = src => { try { const name = new URL(src).pathname.split('/').pop(); try { return decodeURIComponent(name); } catch { return name; } } catch { return '公开素材'; } };
const rewriteReferences = (prompt,sources,bySource,label='图片') => prompt.replace(new RegExp('@'+label+'(\\d+)','g'),(match,n)=>{
  const index=Number(n)-1;if(index<0||index>=sources.length)return match;
  return bySource.get(sources[index])?.alias||`[待上传${label}${n}]`;
});

export function normalizeExampleOperation(node){
  node.settings||={};
  if(!node.operation&&/分镜.*逐秒拆分|逐秒拆分/.test(node.title||'')){node.operation='frames';Object.assign(node.settings,{mode:'per-second',interval:1,maxFrames:30,contactSheet:true});}
  if(!node.operation&&/脚本拆解|视频拆解/.test(node.title||'')){node.operation='chat';node.skill='视频拆解';node.prompt||='分析上游原视频的镜头时间、画面、动作、运镜与对白，返回可编辑的分镜JSON；对白依据原声转写，不要编造。';}
  if(!node.operation&&/动作捕捉|动作参考/.test(node.title||'')){node.operation='action-reference';node.settings.style='pose';}
  if(node.operation==='face-privacy'&&!node.settings.regions?.length)node.settings.autoDetectFaces=true;
  return node;
}

// The caller chooses a public case ID. URLs always come from the captured catalog,
// never from request input; applying a case does not call a model or create a job.
export function createExamples({store,dataDir,config={},fetchImpl=fetch,cases: supplied,catalog: suppliedCatalog,publicDir=PUBLIC}) {
  const pending = new Map();
  let cases, catalog;
  const load = async () => {
    cases ||= supplied || JSON.parse(await readFile(join(publicDir,'source/cases.json'),'utf8'));
    catalog ||= suppliedCatalog || JSON.parse(await readFile(join(publicDir,'source/catalog.json'),'utf8'));
  };
  const media = new MediaFiles({dataDir,ffmpegPath:config.ffmpegPath});
  let ready;
  async function importSource(src,kind) {
    const source = new URL(src);
    const localOnly=source.origin==='https://assets.example.invalid';
    if((!localOnly&&source.origin!=='https://daai-asset.da-ai.vip')||source.username||source.password)throw new Error('案例素材地址不属于公开素材库');
    const key = sourceKey(src);
    const existing = [...store.assets.values()].find(asset=>asset.exampleSource && sourceKey(asset.exampleSource)===key && asset.kind===kind && !asset.archived);
    if(existing){const url=`/api/assets/${existing.id}/file`;if(existing.url!==url){existing.url=url;await store.persist();}return existing;}
    if(pending.has(key))return pending.get(key);
    const promise=(async()=>{
      const cached=catalog.find(entry=>entry.url===src) || catalog.find(entry=>typeof entry.url==='string'&&sourceKey(entry.url)===key);
      let bytes;
      if(cached?.path) {
        if(typeof cached.path!=='string'||!cached.path.startsWith('/source/'))throw new Error('案例缓存路径无效');
        const file=resolve(publicDir,'.'+cached.path);
        const root=resolve(publicDir,'source')+sep;
        if(!file.startsWith(root))throw new Error('案例缓存路径无效');
        const canonicalFile=await realpath(file),canonicalRoot=(await realpath(resolve(publicDir,'source')))+sep;
        if(!canonicalFile.startsWith(canonicalRoot))throw new Error('案例缓存路径无效');
        const details=await stat(canonicalFile);
        if(!details.isFile()||details.size>MAX_BYTES)throw new Error('案例素材超过100MB或缓存无效');
        bytes=await readFile(canonicalFile);
      } else {
        if(localOnly)throw new Error('Local example asset is unavailable');
        const response=await fetchImpl(src,{signal:AbortSignal.timeout(60_000),redirect:'error'});
        if(!response.ok)throw new Error('公开案例素材暂时无法读取');
        if(Number(response.headers.get('content-length'))>MAX_BYTES)throw new Error('案例素材超过100MB');
        const reader=response.body.getReader();const chunks=[];let size=0;
        try { for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>MAX_BYTES){await reader.cancel();throw new Error('案例素材超过100MB');}chunks.push(value);} }
        finally{reader.releaseLock();}
        bytes=Buffer.concat(chunks);
      }
      let mime=imageMime(bytes);
      if(kind==='audio') {
        if(bytes.toString('ascii',0,3)==='ID3'||(bytes[0]===0xff&&(bytes[1]&0xe0)===0xe0))mime='audio/mpeg';
        else if(bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WAVE')mime='audio/wav';
        else if(bytes.toString('ascii',4,8)==='ftyp')mime='audio/mp4';
        else if(bytes.toString('ascii',0,4)==='OggS')mime='audio/ogg';
        else throw new Error('案例声音内容无效');
      }
      if(kind==='reference') {
        if(bytes.toString('ascii',4,8)==='ftyp')mime='video/mp4';
        else if(bytes.subarray(0,4).equals(Buffer.from([26,69,223,163])))mime='video/webm';
        else throw new Error('案例视频内容无效');
      } else if(!mime)throw new Error('案例图片内容无效');
      const id=crypto.randomUUID();const asset={id,kind,name:sourceName(src)||'案例素材',url:`/api/assets/${id}/file`,mime,size:bytes.length,createdAt:now(),source:'upload',origin:'example',exampleSource:src};
      await writeFile(join(dataDir,'assets',id),bytes,{mode:0o600});
      if(kind==='reference'||kind==='audio') {
        try{ready ||= media.ready();await ready;asset.duration=await media.duration(asset,undefined,121);}
        catch{await unlink(join(dataDir,'assets',id)).catch(()=>{});throw new Error('案例媒体无法解码');}
      }
      const label=kind==='reference'?'视频':kind==='audio'?'音频':'图片';
      const aliasPattern=new RegExp(`^@${label}(\\d+)$`);
      asset.alias='@'+label+(1+Math.max(0,...[...store.assets.values()].map(a=>Number(a.alias?.match(aliasPattern)?.[1])||0)));
      store.assets.set(id,asset);
      try{await store.persist();}catch(error){store.assets.delete(id);await unlink(join(dataDir,'assets',id)).catch(()=>{});throw error;}
      return asset;
    })().finally(()=>pending.delete(key));
    pending.set(key,promise);return promise;
  }
  return {async apply(id){
    await load();const example=cases.find(item=>item.id===id);if(!example)throw new HttpError(404,'案例不存在');
    const warnings=[];const warn=message=>{if(!warnings.includes(message))warnings.push(message);};
    const importMany=async(sources)=>{
      const assets=[],bySource=new Map();
      for(const src of [...new Set(sources)]){try{const asset=await importSource(src,mediaKind(src));bySource.set(src,asset);if(!assets.some(item=>item.id===asset.id))assets.push(asset);}catch(error){warn('素材需重新上传：'+sourceName(src));}}
      return {assets,bySource};
    };
    let type,data,route;
    if(example.kind==='canvas') {
      type='canvas';const idMap=new Map(example.nodes.map(node=>[node.id,crypto.randomUUID()]));const nodes=[];
      for(const raw of example.nodes){
        const node=normalizeExampleOperation(structuredClone(raw));
        const usable=(node.exampleSources||[]).filter(src=>node.type==='video'?mediaKind(src)==='reference':node.type==='image'?mediaKind(src)==='product':false);
        const {assets,bySource}=await importMany(usable);
        node.id=idMap.get(raw.id);node.dependencies=(raw.dependencies||[]).map(parent=>idMap.get(parent)).filter(Boolean);node.assetIds=assets.map(asset=>asset.id);
        node.exampleOriginalPrompt=raw.prompt||'';node.prompt=rewriteReferences(node.prompt||node.exampleOriginalPrompt,usable,bySource);
        node.exampleNeedsVideo=node.type==='video'&&!node.operation&&!assets.length&&!node.prompt?.trim()&&(!node.dependencies.length||!!node.exampleSources?.length);
        node.exampleNeedsUpload=usable.some(src=>!bySource.has(src));
        if(node.type==='image'&&!assets.length&&!usable.length&&!node.prompt?.trim()&&!node.dependencies.length){node.exampleNeedsUpload=true;warn(`图片节点“${node.title}”需上传素材；公开案例未提供可导入图片`);}
        if(node.exampleNeedsVideo){node.exampleNeedsUpload=true;warn(`视频节点“${node.title}”需上传原视频；案例预览图不作为视频素材`);}
        if(node.type==='image')node.settings.resolution=(node.settings.imageResolution||'2k');
        nodes.push(node);
      }
      const minX=Math.min(...nodes.map(n=>n.x)),minY=Math.min(...nodes.map(n=>n.y));
      for(const node of nodes){node.x=node.x-minX+80;node.y=node.y-minY+90;}
      data={nodes,viewport:{x:0,y:0,zoom:.65},isTemplate:false,messages:[],exampleId:id,warnings};
    } else {
      const tool=example.kind==='image'?'image':'video';
      type='draft';const imageSources=(example.referenceImages||[]).map(image=>image.src),videoSources=tool==='video'?(example.referenceVideos||[]).map(item=>item.src):[],audioSources=tool==='video'?(example.referenceAudio||[]).map(item=>item.src):[];
      const {assets,bySource}=await importMany([...imageSources,...videoSources,...audioSources]);
      let prompt=rewriteReferences(example.prompt||'',imageSources,bySource);
      prompt=rewriteReferences(prompt,videoSources,bySource,'视频');prompt=rewriteReferences(prompt,audioSources,bySource,'音频');prompt=rewriteReferences(prompt,audioSources,bySource,'声音');
      const ratio=example.ratio||'9:16';
      data={tool,prompt,exampleOriginalPrompt:example.prompt||'',selected:assets.map(asset=>asset.id),assetRoles:Object.fromEntries(assets.map(asset=>[asset.id,asset.kind])),skill:'',counts:[2,2,1,1,0,0,0,0,0],settings:{ratio,resolution:tool==='image'?(/^[124]K$/i.test(example.resolution)?example.resolution:'2K'):(example.resolution==='480p'?'480p':'768P'),imageResolution:tool==='image'?(/^[124]k$/i.test(example.resolution)?example.resolution.toLowerCase():'2k'):'1k',duration:Math.max(4,Math.min(60,example.duration||12)),audio:true,format:example.format||'png',quality:'high',language:'中文'},exampleId:id,warnings};
      route='/toolbox/'+(tool==='image'?'image-generation':'video-generation');
    }
    const record={id:crypto.randomUUID(),type,title:example.title.split(' | ')[0],data,archived:false,createdAt:now(),updatedAt:now()};
    store.records.set(record.id,record);await store.persist();
    return {record,route:type==='canvas'?'/canvas/'+record.id:route+'?draft='+record.id,warnings};
  }};
}
