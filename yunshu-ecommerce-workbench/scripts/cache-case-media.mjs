import { readFile, writeFile, unlink } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { extname } from 'node:path';
const cases=JSON.parse(await readFile('public/source/cases.json','utf8'));
const catalog=JSON.parse(await readFile('public/source/catalog.json','utf8'));
const key=url=>url.split('?')[0];
const known=new Set(catalog.map(item=>key(item.url)));
// These URLs were read from the rendered public cases; no guessed asset paths.
const queue=[...new Map(cases.flatMap(item=>[...item.nodes.flatMap(node=>node.exampleSources||[]),...[...item.referenceImages,...(item.referenceVideos||[]),...(item.referenceAudio||[])].map(image=>image.src)]).filter(url=>url.startsWith('https://daai-asset.da-ai.vip/')&&!known.has(key(url))).map(url=>[key(url),url])).values()];
let added=0,failed=0,totalBytes=0;
await Promise.all(Array.from({length:4},async()=>{
  while(queue.length){
    const url=queue.shift();let path;
    try{
      const response=await fetch(url,{signal:AbortSignal.timeout(30000),redirect:'error'});
      if(!response.ok)throw new Error('HTTP '+response.status);
      const maximum=100*1024*1024;if(Number(response.headers.get('content-length'))>maximum)throw new Error('over100MB');
      const chunks=[];let size=0;for await(const chunk of response.body){size+=chunk.length;if(size>maximum)throw new Error('over100MB');chunks.push(chunk);}
      const bytes=Buffer.concat(chunks),source=new URL(url),ext=extname(source.pathname).toLowerCase();
      if(!['.jpg','.jpeg','.png','.webp','.mp4','.webm','.mov','.mp3','.wav','.m4a','.ogg'].includes(ext))throw new Error('unsupported media');
      const name=createHash('sha256').update(key(url)).digest('hex').slice(0,20)+ext;
      path='public/source/'+name;await writeFile(path,bytes);
      catalog.push({name:source.pathname.split('/').pop(),path:'/source/'+name,url,kind:/\.(mp4|webm|mov)$/.test(ext)?'video':/\.(mp3|wav|m4a|ogg)$/.test(ext)?'audio':'image'});
      added++;totalBytes+=size;
      if(added%20===0)console.log(`Cached ${added} files; ${queue.length} remaining`);
    }catch(error){failed++;if(path)await unlink(path).catch(()=>{});console.log('Unavailable '+new URL(url).pathname.split('/').pop()+': '+error.message);}
  }
}));
await writeFile('public/source/catalog.json',JSON.stringify(catalog,null,2));
console.log(JSON.stringify({added,failed,megabytes:Math.round(totalBytes/1024/1024)}));
