import { mkdir,readFile,writeFile,chmod,readdir,stat,unlink } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname,join,resolve,basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pipeline } from 'node:stream/promises';
import { Readable,Transform } from 'node:stream';
const run=promisify(execFile),root=resolve(dirname(fileURLToPath(import.meta.url)),'..'),destination=resolve(process.argv[2]||join(root,'.models/interpolation'));
const url='https://github.com/nihui/rife-ncnn-vulkan/releases/download/20221029/rife-ncnn-vulkan-20221029-macos.zip';
const zip=join(destination,'rife-ncnn-vulkan-20221029-macos.zip');
if(process.platform!=='darwin')throw new Error('此安装程序安装官方macOS包；Linux请使用官方Linux发布包并设置RIFE路径。');
await mkdir(destination,{recursive:true});
let valid=false;try{await run('unzip',['-tqq',zip],{maxBuffer:1024*1024});valid=true;}catch{}
if(!valid){console.log('下载官方RIFE模型和macOS运行程序（约416MB）');const response=await fetch(url);if(!response.ok||!response.body)throw new Error('官方RIFE下载失败');const partial=zip+'.partial';let size=0,next=32*1024*1024;const bound=new Transform({transform(chunk,encoding,callback){size+=chunk.length;if(size>500*1024*1024){callback(new Error('官方包超过下载上限'));return;}if(size>=next){console.log(`已下载 ${Math.round(size/1024/1024)} MB`);next+=32*1024*1024;}callback(null,chunk);}});await pipeline(Readable.fromWeb(response.body),bound,createWriteStream(partial,{mode:0o600}));const {rename}=await import('node:fs/promises');await rename(partial,zip);await run('unzip',['-tqq',zip],{maxBuffer:1024*1024});}
const {stdout}=await run('unzip',['-Z1',zip],{maxBuffer:4*1024*1024}),entries=stdout.trim().split('\n');
const binary=entries.find(name=>/\/rife-ncnn-vulkan$/.test(name)||name==='rife-ncnn-vulkan'),models=entries.filter(name=>/\/rife-v4\.6\/[^/]+\.(bin|param)$/.test(name)||/^rife-v4\.6\/[^/]+\.(bin|param)$/.test(name));
if(!binary||models.length<2)throw new Error('官方包未包含所需运行程序和RIFE v4.6模型');
await mkdir(join(destination,'rife-v4.6'),{recursive:true});
for(const name of [binary,...models]){const relativePath=name===binary?'rife-ncnn-vulkan':'rife-v4.6/'+basename(name),path=join(destination,relativePath);const {stdout:bytes}=await run('unzip',['-p',zip,name],{encoding:'buffer',maxBuffer:256*1024*1024});await writeFile(path,bytes,{mode:0o600});}
await chmod(join(destination,'rife-ncnn-vulkan'),0o700);const files=[];
for(const relativePath of ['rife-ncnn-vulkan',...(await readdir(join(destination,'rife-v4.6'))).map(name=>'rife-v4.6/'+name)]){const bytes=await readFile(join(destination,relativePath));files.push({relativePath,size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});}
const architecture=(await run('file',[join(destination,'rife-ncnn-vulkan')])).stdout.trim();
const manifest={provider:'rife-ncnn-vulkan',model:'RIFE v4.6',release:'20221029',source:url,architecture,installedAt:new Date().toISOString(),files};
await writeFile(join(destination,'install.json'),JSON.stringify(manifest,null,2),{mode:0o600});
for(const [name,source] of [['RIFE-LICENSE.txt','https://raw.githubusercontent.com/nihui/rife-ncnn-vulkan/a7532fc/LICENSE'],['NCNN-LICENSE.txt','https://raw.githubusercontent.com/Tencent/ncnn/master/LICENSE.txt']]){const response=await fetch(source);if(!response.ok)throw new Error('模型许可下载失败');await writeFile(join(destination,name),await response.text(),{mode:0o600});}
console.log('已安装RIFE v4.6，运行程序架构：'+architecture.replace(/^.*?: /,''));
await unlink(zip);
console.log('已清理416MB下载包；下一步运行神经插帧测试，确认本机GPU推理和音轨保留。');
