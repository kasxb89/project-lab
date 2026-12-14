import { open, access } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join, dirname } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { findFfmpeg, MediaFiles } from './providers/media-files.mjs';
import { runLocalMedia } from './media-concurrency.mjs';

const run = promisify(execFile), caches = new WeakMap();
const bad = message => Object.assign(new Error(message), {status:400,code:'YCAPI_MEDIA_METADATA'});
export async function prepareYcapiAssets({input,store,dataDir,config={},signal}) {
  if (!input?.settings?.modelId?.startsWith('ycapi-') || !['image','image-set','video','clone'].includes(input.tool)) return;
  let cache=caches.get(store); if(!cache)caches.set(store,cache=new Map());
  const ids=[...new Set([...(input.assetIds||[]),...(input.sourceImageId?[input.sourceImageId]:[])])];
  for (const id of ids) {
    if(typeof id!=='string'||!/^[a-f0-9-]{36}$/i.test(id))throw bad('素材 ID 无效');
    const asset=store.assets.get(id); if(!asset||asset.archived)throw bad('参考素材不存在或已归档');
    let file;
    try {
      file=await open(join(dataDir,'assets',id),constants.O_RDONLY|(constants.O_NOFOLLOW||0));
      const stat=await file.stat(); if(!stat.isFile()||!stat.size||stat.size>100*1024*1024)throw bad('参考素材文件无效或超过100MB');
      const signature=`${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}`;
      if(cache.get(id)===signature)continue;
      const ffmpeg=await findFfmpeg(config.ffmpegPath);
      const sibling=join(dirname(ffmpeg),'ffprobe'); let ffprobe='ffprobe';
      try{await access(sibling,constants.X_OK);ffprobe=sibling;}catch{}
      let raw;
      try { const result=await runLocalMedia(()=>run(ffprobe,['-v','error','-protocol_whitelist','file,pipe','-probesize','10000000','-analyzeduration','10000000','-show_streams','-show_format','-of','json',join(dataDir,'assets',id)],{signal,timeout:20000,maxBuffer:2*1024*1024}),{signal});raw=JSON.parse(result.stdout); }
      catch(error){if(signal?.aborted)throw signal.reason;throw bad('无法解析参考素材的真实尺寸、时长或帧率，请检查媒体文件及 FFprobe 安装');}
      const image=asset.mime?.startsWith('image/'), audio=asset.mime?.startsWith('audio/');
      const stream=raw.streams?.find(s=>s.codec_type===(audio?'audio':'video'));
      if(!stream)throw bad('参考素材内容与媒体类型不符');
      const positive=n=>Number.isFinite(Number(n))&&Number(n)>0?Number(n):undefined;
      asset.size=stat.size;
      if(!audio){const w=positive(stream.width),h=positive(stream.height);if(!w||!h)throw bad('参考素材缺少可解析的实际尺寸');asset.width=w;asset.height=h;}
      if(!image){let d=positive(stream.duration)||positive(raw.format?.duration);if(!d){
        // MediaRecorder WebM is often streamed without a seekable duration.
        // Decode a bounded interval instead of trusting browser metadata.
        const media=new MediaFiles({dataDir,ffmpegPath:ffmpeg});await media.ready(signal);
        d=await media.duration(asset,signal,301);
        if(!positive(d)||d>300)throw bad('参考素材无法测量实际时长，或超过300秒');
      }asset.duration=d;}
      if(!image&&!audio){const rate=value=>{const [n,d]=String(value).split('/').map(Number);return positive(d>0?n/d:NaN);},fps=rate(stream.avg_frame_rate)||rate(stream.r_frame_rate);if(!fps)throw bad('参考视频缺少可解析的实际帧率');asset.fps=fps;}
      cache.set(id,signature);await store.persist();
    } finally {await file?.close();}
  }
}
