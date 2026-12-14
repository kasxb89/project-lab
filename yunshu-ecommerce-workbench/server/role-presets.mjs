import { mkdir, open, writeFile, unlink } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import { currentOwner } from './tenant-context.mjs';
import { HttpError } from './validation.mjs';

export const ROLE_PRESET_CATEGORIES = Object.freeze([
  {id:'young-female',category:'年轻女性'}, {id:'young-male',category:'年轻男性'},
  {id:'mature-female',category:'成熟女性'}, {id:'mature-male',category:'成熟男性'},
  {id:'senior-female',category:'银发女性'}, {id:'senior-male',category:'银发男性'},
  {id:'athletic-female',category:'运动女性'}, {id:'athletic-male',category:'运动男性'},
]);
const defaultDir=fileURLToPath(new URL('../public/presets/',import.meta.url));
async function localRead(path,maximum){let handle;try{handle=await open(path,constants.O_RDONLY|(constants.O_NOFOLLOW||0));const info=await handle.stat();if(!info.isFile()||!info.size||info.size>maximum)throw new Error('invalid-size');return await handle.readFile();}finally{await handle?.close();}}
function pngInfo(bytes){
  if(bytes.length<57||!bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))||bytes.toString('ascii',12,16)!=='IHDR'||bytes.readUInt32BE(8)!==13)throw new Error('invalid-png');
  const width=bytes.readUInt32BE(16),height=bytes.readUInt32BE(20),bits=bytes[24],color=bytes[25],channels={0:1,2:3,3:1,4:2,6:4}[color];
  if(width<64||height<64||width>4096||height>4096||width*height>4000000||![8,16].includes(bits)||!channels||bytes[28]!==0)throw new Error('invalid-portrait-size');
  const chunks=[];let end=false;
  for(let offset=8;offset+12<=bytes.length;){const size=bytes.readUInt32BE(offset);if(size>10*1024*1024||offset+size+12>bytes.length)throw new Error('invalid-png-chunk');const kind=bytes.toString('ascii',offset+4,offset+8);if(kind==='IDAT')chunks.push(bytes.subarray(offset+8,offset+8+size));if(kind==='IEND'){end=true;break;}offset+=size+12;}
  if(!end||!chunks.length)throw new Error('incomplete-png');
  const decoded=inflateSync(Buffer.concat(chunks),{maxOutputLength:40*1024*1024});if(decoded.length!==height*(1+Math.ceil(width*channels*bits/8)))throw new Error('invalid-png-data');
  return {width,height};
}

/** Shared virtual portraits become private workspace assets on use; no AI request. */
export function createRolePresets({store,dataDir,presetDir=defaultDir}={}){
  if(!store?.assets||!store?.records||typeof store.persist!=='function'||typeof dataDir!=='string')throw new Error('预设人物需要有效资产库');
  const locks=new Map();
  async function manifest(){try{const input=JSON.parse((await localRead(join(presetDir,'role-presets.json'),64*1024)).toString('utf8'));return input?.version===1&&Array.isArray(input.presets)?input.presets:[];}catch{return [];}}
  async function load(preset,entries){const entry=entries.find(item=>item?.id===preset.id);if(!entry||entry.file!==preset.id+'.png')return undefined;try{const bytes=await localRead(join(presetDir,entry.file),10*1024*1024);return {bytes,...pngInfo(bytes),description:typeof entry.description==='string'?entry.description.slice(0,1000):'',file:entry.file};}catch{return undefined;}}
  async function list(){const entries=await manifest();return Promise.all(ROLE_PRESET_CATEGORIES.map(async preset=>{const image=await load(preset,entries);return {...preset,title:'AI虚构人物参考 · '+preset.category,available:!!image,storageMode:'local-reference',trained:false,...(image?{imageUrl:'/presets/'+image.file,width:image.width,height:image.height,description:image.description}:{reason:'人物参考图片尚未准备完成'})};}));}
  async function use(id){
    const preset=ROLE_PRESET_CATEGORIES.find(item=>item.id===id);if(!preset)throw new HttpError(404,'人物类别不存在','ROLE_PRESET_NOT_FOUND');
    const key=currentOwner()+':'+id;if(locks.has(key))return locks.get(key);
    const promise=(async()=>{
      const existing=[...store.records.values()].find(record=>record.type==='role'&&!record.archived&&record.data.presetId===id);
      const saved=existing?.data.imageIds?.[0]&&store.assets.get(existing.data.imageIds[0]);if(existing&&saved&&!saved.archived)return {role:existing,asset:saved,reused:true};
      const image=await load(preset,await manifest());if(!image)throw new HttpError(409,'此人物参考尚未准备完成，暂时不能使用','ROLE_PRESET_UNAVAILABLE');
      await mkdir(join(dataDir,'assets'),{recursive:true});const assetId=crypto.randomUUID(),roleId=crypto.randomUUID(),time=new Date().toISOString(),path=join(dataDir,'assets',assetId);
      const asset={id:assetId,kind:'person',name:'AI虚构人物参考-'+preset.category+'.png',url:'/api/assets/'+assetId+'/file',mime:'image/png',size:image.bytes.length,width:image.width,height:image.height,source:'generated',tool:'role-preset',presetId:id,createdAt:time};
      const role={id:roleId,type:'role',title:'AI虚构人物参考 · '+preset.category,data:{imageIds:[assetId,null,null,null,null,null],authorized:true,storageMode:'local-reference',creationMethod:'image',category:preset.category,presetId:id,synthetic:true,trained:false,description:image.description},archived:false,createdAt:time,updatedAt:time};
      await writeFile(path,image.bytes,{flag:'wx',mode:0o600});
      try{const number=1+Math.max(0,...[...store.assets.values()].filter(item=>item.kind==='person').map(item=>Number(item.alias?.match(/(\d+)$/)?.[1])||0));asset.alias='@人物'+number;store.assets.set(assetId,asset);store.records.set(roleId,role);await store.persist();return {role,asset,reused:false};}
      catch(error){store.assets.delete(assetId);store.records.delete(roleId);await unlink(path).catch(()=>{});throw error;}
    })().finally(()=>locks.delete(key));locks.set(key,promise);return promise;
  }
  return {list,use};
}
