import { createHash } from 'node:crypto';
import { mkdir,open,readFile,rename,rm,stat,writeFile } from 'node:fs/promises';
import { resolve,dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VISION_MODELS } from '../server/providers/vision-media.mjs';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..'),directory=resolve(root,'.models/vision');
const sources={
  pose:'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task',
  'face-privacy':'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite',
  depth:'https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/c70d1ddbcd93c9bda8098268cc3554adf5e8dd4f/onnx/model.onnx',
};
await mkdir(directory,{recursive:true,mode:0o700});
for(const [operation,model] of Object.entries(VISION_MODELS)) {
  const target=resolve(directory,model.file);
  try{if((await stat(target)).size===model.bytes&&createHash('sha256').update(await readFile(target)).digest('hex')===model.sha256){console.log(`${model.name}: 已校验现有模型`);continue;}}catch{}
  const temporary=target+'.download';let handle;
  try{const response=await fetch(sources[operation],{signal:AbortSignal.timeout(600000)});if(!response.ok||!response.body)throw new Error('视觉模型下载失败');handle=await open(temporary,'w',0o600);const hash=createHash('sha256');let size=0;
    for await(const block of response.body){size+=block.byteLength;if(size>model.bytes)throw new Error('视觉模型下载超过锁定大小');hash.update(block);let offset=0;while(offset<block.byteLength){const {bytesWritten}=await handle.write(block,offset,block.byteLength-offset);if(!bytesWritten)throw new Error('模型写入失败');offset+=bytesWritten;}}
    if(size!==model.bytes||hash.digest('hex')!==model.sha256)throw new Error('视觉模型大小或SHA256不匹配');await handle.close();handle=undefined;await rename(temporary,target);console.log(`${model.name}: 已下载并验证`);
  }finally{await handle?.close();await rm(temporary,{force:true});}
}
await writeFile(resolve(directory,'manifest.json'),JSON.stringify({models:Object.entries(VISION_MODELS).map(([operation,model])=>({operation,...model,source:sources[operation]})),installedAt:new Date().toISOString()},null,2),{mode:0o600});
// Test images are optional and remain in the ignored model directory. They are
// official MediaPipe samples used for inference checks, never product avatars.
if(process.argv.includes('--test-fixtures')) {
  await mkdir(resolve(directory,'fixtures'),{recursive:true,mode:0o700});
  for(const name of ['pose.jpg','portrait.jpg']){const response=await fetch('https://storage.googleapis.com/mediapipe-assets/'+name,{signal:AbortSignal.timeout(30000)});if(!response.ok)throw new Error('官方测试图片下载失败');const bytes=Buffer.from(await response.arrayBuffer());if(bytes.length>5*1024*1024||bytes[0]!==255||bytes[1]!==216)throw new Error('测试图片格式异常');await writeFile(resolve(directory,'fixtures',name),bytes,{mode:0o600});}
}
console.log('视觉模型已准备好；未调用收费接口。');
