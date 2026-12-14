import { constants, closeSync, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const paths=Object.freeze({
  skillPath:fileURLToPath(new URL('../skills/super-director/SKILL.md',import.meta.url)),
  sourcePath:fileURLToPath(new URL('../skills/super-director/source.json',import.meta.url)),
  vendorPath:fileURLToPath(new URL('../skills/vendor/short-drama-storyboard/SKILL.md',import.meta.url)),
});
export const DIRECTOR_RUNTIME_SKILL_LIMITS=Object.freeze({bodyBytes:12*1024,fileBytes:16*1024,sourceBytes:8*1024,vendorBytes:128*1024});
const digest=value=>createHash('sha256').update(value).digest('hex');
const invalid=message=>{throw new Error('编导技能包无效：'+message);};
function localBytes(path,maximum,label){
  let descriptor;
  try{
    const entry=lstatSync(path);
    if(!entry.isFile()||entry.isSymbolicLink())invalid(label+'必须是项目内普通文件');
    descriptor=openSync(path,constants.O_RDONLY|(constants.O_NOFOLLOW||0));
    const before=fstatSync(descriptor,{bigint:true});
    if(!before.isFile()||before.size<1n||before.size>BigInt(maximum))invalid(label+'大小超出受控上限');
    const bytes=readFileSync(descriptor),after=fstatSync(descriptor,{bigint:true});
    if(BigInt(bytes.length)!==before.size||['size','dev','ino','mtimeNs','ctimeNs'].some(key=>before[key]!==after[key]))invalid(label+'读取期间发生变化');
    return bytes;
  }catch(error){
    if(error?.message?.startsWith('编导技能包无效：'))throw error;
    invalid(label+'无法从项目固定路径读取');
  }finally{if(descriptor!==undefined)closeSync(descriptor);}
}
function utf8(bytes,label){try{return new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{invalid(label+'不是有效UTF-8');}}
function sourceIdentity(value){
  if(!value||typeof value!=='object'||Array.isArray(value)||value.schemaVersion!==1
    ||typeof value.id!=='string'||!/^[a-z0-9][a-z0-9._:-]{0,99}$/.test(value.id)
    ||typeof value.upstreamRepo!=='string'||!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value.upstreamRepo)
    ||typeof value.ref!=='string'||!/^[a-f0-9]{40}$/.test(value.ref)
    ||value.license!=='MIT'||typeof value.sha256!=='string'||!/^[a-f0-9]{64}$/.test(value.sha256))invalid('来源标识、MIT许可、提交或摘要缺失');
  let url;try{url=new URL(value.url);}catch{invalid('来源链接格式错误');}
  const prefix='/'+value.upstreamRepo+'/tree/'+value.ref+'/';
  if(url.protocol!=='https:'||url.hostname!=='github.com'||url.port||url.username||url.password||url.search||url.hash
    ||!url.pathname.startsWith(prefix)||url.pathname.slice(prefix.length).split('/').some(part=>!part||part==='.'||part==='..'))invalid('来源链接必须固定到GitHub提交内的技能目录');
  return Object.freeze({id:value.id,upstreamRepo:value.upstreamRepo,url:url.href,ref:value.ref,license:value.license,sha256:value.sha256});
}

/** A startup-only local data loader. No request, environment setting or user path reaches it. */
export function loadDirectorRuntimeSkill({skillPath=paths.skillPath,sourcePath=paths.sourcePath,vendorPath=paths.vendorPath}={}){
  const limits=DIRECTOR_RUNTIME_SKILL_LIMITS;
  let text=utf8(localBytes(skillPath,limits.fileBytes,'适配技能'),'适配技能').replace(/\r\n/g,'\n');
  if(text.startsWith('---\n')){
    const end=text.indexOf('\n---',4);
    if(end<0||!/^\n---(?:\n|$)/.test(text.slice(end)))invalid('技能frontmatter未闭合');
    text=text.slice(end+4).replace(/^\n/,'');
  }
  const body=text.trim();
  if(!body||Buffer.byteLength(body,'utf8')>limits.bodyBytes||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(body))invalid('适配正文为空、过长或含控制字符');
  let provenance;try{provenance=JSON.parse(utf8(localBytes(sourcePath,limits.sourceBytes,'来源记录'),'来源记录'));}catch(error){if(error?.message?.startsWith('编导技能包无效：'))throw error;invalid('来源记录不是JSON');}
  const source=sourceIdentity(provenance);
  if(digest(localBytes(vendorPath,limits.vendorBytes,'原始技能'))!==source.sha256)invalid('原始技能摘要与固定来源记录不一致');
  return Object.freeze({body,bodySha256:digest(body),source});
}

// Read the checked-in adapter once per server process. Updates require a normal
// runtime restart and a new identity; never hot-replace an approved task's rules.
export const DIRECTOR_RUNTIME_SKILL=loadDirectorRuntimeSkill();
