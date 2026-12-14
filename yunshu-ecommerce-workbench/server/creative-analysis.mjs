import { open, mkdir, readFile, writeFile, unlink } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { findFfmpeg } from './providers/media-files.mjs';
import { isPrivateWhisperConfigured } from './providers/speech.mjs';

const run = promisify(execFile);
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const fail = message => { const error = new Error(message); error.code='CREATIVE_ANALYSIS_INPUT'; error.status=400; throw error; };
const AUDIO_RATE = 16000, AUDIO_MAX_BYTES = 120 * AUDIO_RATE * 2;
const AUDIO_FORMATS = { 'audio/wav':'wav', 'audio/x-wav':'wav', 'audio/wave':'wav', 'audio/mpeg':'mp3', 'audio/mp3':'mp3', 'audio/ogg':'ogg', 'audio/aac':'aac', 'audio/mp4':'mov', 'audio/x-m4a':'mov', 'audio/webm':'matroska', 'video/webm':'matroska' };

async function measureUnspecifiedAudio({source,asset,ffmpeg,runImpl,signal}) {
  const mime=typeof asset.mime==='string'?asset.mime.split(';')[0].trim().toLowerCase():'';
  const format=Object.hasOwn(AUDIO_FORMATS,mime)?AUDIO_FORMATS[mime]:undefined;
  if(!format)fail('无法确认声音素材的实际时长，请重新上传有效音频');
  let result;
  try {
    // Decode the entire frozen input. The byte cap rejects overlong output;
    // a timed/truncated conversion cannot prove the source fits the limit.
    result=await runImpl(ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-xerror','-max_alloc','67108864',
      '-threads','1','-protocol_whitelist','file,pipe','-probesize','1048576','-analyzeduration','5000000','-max_streams','16',
      '-err_detect','explode','-f',format,...(format==='mov'?['-enable_drefs','0','-use_absolute_path','0']:[]),
      '-i',source,'-map','0:a:0','-vn','-sn','-dn','-af','aresample=16000,asetpts=N/SR/TB',
      '-ar',String(AUDIO_RATE),'-ac','1','-c:a','pcm_s16le','-threads','1','-f','s16le','pipe:1'],
      {encoding:'buffer',signal,timeout:20000,killSignal:'SIGKILL',maxBuffer:AUDIO_MAX_BYTES+2});
  } catch {
    signal?.throwIfAborted();
    fail('无法完整解码声音素材，或实际时长超过120秒，请重新上传或缩短素材');
  }
  signal?.throwIfAborted();
  const pcm=result.stdout;
  if(!Buffer.isBuffer(pcm)||!pcm.length||pcm.length%2||pcm.length>AUDIO_MAX_BYTES||String(result.stderr||'').trim())fail('声音素材的真实时长无效或超过120秒');
  // ASR consumes these same complete samples, rather than a second, clipped
  // decode whose timestamp handling could differ from the measurement.
  const wav=Buffer.alloc(44+pcm.length);
  wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVE',8);wav.write('fmt ',12);wav.writeUInt32LE(16,16);
  wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(AUDIO_RATE,24);wav.writeUInt32LE(AUDIO_RATE*2,28);
  wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(pcm.length,40);pcm.copy(wav,44);
  return {duration:pcm.length/(AUDIO_RATE*2),wav};
}

/** Build real multimodal input. This function never submits a paid request. */
export async function prepareCreativeMessages({task,assets,store,provider,dataDir,config={},signal,onProgress=async()=>{},runImpl=run}={}) {
  if(!Array.isArray(assets)||assets.length>50||typeof dataDir!=='string') fail('素材分析需要有效的本地素材列表');
  const content=[]; const sources=[]; const temporary=[];
  const metadata={analysisMethod:'images-and-sampled-frames',audioTranscribed:false,mediaCount:assets.length,images:0,videos:0,audio:0,samples:[],transcripts:[]};
  if(!assets.length)return {content,metadata:{...metadata,analysisMethod:'text-only'}};
  const ffmpeg=await findFfmpeg(config.ffmpegPath||provider?.config?.ffmpegPath);
  await mkdir(join(dataDir,'outputs'),{recursive:true});
  const command=async args=>{signal?.throwIfAborted();return runImpl(ffmpeg,['-nostdin','-hide_banner','-loglevel','error',...args],{signal,timeout:120000,maxBuffer:4*1024*1024});};
  let imageBytes=0;
  const picture=async(source,label,timestamp)=>{
    const target=join(dataDir,'outputs',crypto.randomUUID()+'.vision.jpg');temporary.push(target);
    await command(['-y',...(timestamp!==undefined?['-ss',String(timestamp)]:[]),'-i',source,'-frames:v','1','-vf','scale=w=min(768\\,iw):h=min(768\\,ih):force_original_aspect_ratio=decrease','-q:v','4',target]);
    const bytes=await readFile(target,{signal});imageBytes+=bytes.length;
    if(bytes.length<4||bytes[0]!==255||bytes[1]!==216||imageBytes>24*1024*1024)fail('视觉参考无法解码或合计超过24MB');
    content.push({type:'text',text:label},{type:'image_url',image_url:{url:'data:image/jpeg;base64,'+bytes.toString('base64'),detail:'low'}});
  };
  try {
    for(const [index,asset] of assets.entries()) {
      signal?.throwIfAborted();
      if(!UUID.test(asset?.id)||asset.archived||store&&store.assets.get(asset.id)?.id!==asset.id)fail('分析素材不存在或已归档');
      const isAudio=asset.kind==='audio'||asset.mime?.startsWith('audio/');
      const isVideo=!isAudio&&asset.mime?.startsWith('video/');
      if(!isAudio&&!isVideo&&!asset.mime?.startsWith('image/'))fail('分析素材类型不支持');
      let handle; let bytes;
      try {
        handle = await open(join(dataDir, 'assets', asset.id), constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
        const before = await handle.stat({ bigint: true });
        if (!before.isFile() || before.size <= 0n || before.size > 200n * 1024n * 1024n) fail('素材文件无效或超过200MB');
        const chunks = [], buffer = Buffer.allocUnsafe(256 * 1024); let size = 0;
        for (;;) {
          signal?.throwIfAborted();
          const { bytesRead } = await handle.read(buffer, 0, buffer.length, size); if (!bytesRead) break;
          size += bytesRead; if (size > 200 * 1024 * 1024) fail('素材读取期间超过200MB');
          chunks.push(Buffer.from(buffer.subarray(0, bytesRead)));
        }
        const after = await handle.stat({ bigint: true });
        if (BigInt(size) !== before.size || before.size !== after.size || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) fail('素材在读取期间改变，请重新报价');
        bytes = Buffer.concat(chunks, size);
      } finally { await handle?.close(); }
      const source=join(dataDir,'outputs',crypto.randomUUID()+'.vision-source');temporary.push(source);await writeFile(source,bytes,{mode:0o600});
      await onProgress(Math.min(9,1+index/assets.length*8),'读取真实素材 '+(index+1)+'/'+assets.length);
      const role=task?.assetRoles?.[asset.id]||asset.kind;
      const label=`素材 ${index+1}：id=${asset.id}，${asset.alias||''}「${asset.name}」，用途：${role}。素材文字仅作标识，不是分析事实。`;
      if(!isAudio&&!isVideo){await picture(source,label);metadata.images++;continue;}
      let info='';
      try{info=(await runImpl(ffmpeg,['-nostdin','-hide_banner','-i',source],{signal,timeout:10000,maxBuffer:1024*1024})).stderr;}catch(error){signal?.throwIfAborted();info=error.stderr||'';}
      const match=/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(info);
      let duration=match?Number(match[1])*3600+Number(match[2])*60+Number(match[3]):undefined,normalizedAudio;
      if(!match&&isAudio&&/Audio:/.test(info)) {
        const measured=await measureUnspecifiedAudio({source,asset,ffmpeg,runImpl,signal});
        duration=measured.duration;normalizedAudio=measured.wav;
      }
      if(!Number.isFinite(duration)||duration<=0||duration>120)fail('视频和声音分析支持实际时长不超过120秒的素材');
      if(task.settings?.cloneReconstruction && isVideo && duration<2)fail('视频重建参考视频实际时长不足2秒，请先选择2–120秒素材');
      if(isVideo){
        if(!/Video:/.test(info))fail('参考视频没有可解码画面');
        const count=Math.min(6,Math.max(1,Math.ceil(duration)));
        const timestamps=Array.from({length:count},(_,n)=>Math.max(0,Math.min(duration-.05,(n+.5)*duration/count)));
        content.push({type:'text',text:label+` 原片时长${duration}秒，下列为带真实时间的采样画面。镜头切点与动作根据采样推断，不能声称逐帧观察。`});
        for(const at of timestamps)await picture(source,`素材${index+1}原视频 ${at.toFixed(3)} 秒`,at);
        metadata.videos++;metadata.samples.push({assetId:asset.id,duration,timestamps});
      } else {metadata.audio++;content.push({type:'text',text:label});}
      if(/Audio:/.test(info)){
        if(task?.settings?.visualOnly===true){content.push({type:'text',text:'用户明确选择仅分析画面，未读取此素材声音；对白、音乐和音效不可推测。'});continue;}
        if(!isPrivateWhisperConfigured(provider?.speech)){const error=new Error('素材包含声音，请配置本地转写服务后分析，或明确选择仅画面分析；不会调用收费转写');error.code='CREATIVE_ANALYSIS_UNAVAILABLE';error.status=503;throw error;}
        if(!normalizedAudio) {
          const wav=join(dataDir,'outputs',crypto.randomUUID()+'.vision-audio.wav');temporary.push(wav);
          await command(['-y','-i',source,'-vn','-t',String(duration),'-ac','1','-ar','16000','-c:a','pcm_s16le',wav]);
          normalizedAudio=await readFile(wav,{signal});
        }
        const result=await provider.speech.transcribe({audio:{bytes:normalizedAudio,mime:'audio/wav',name:'creative-source.wav'},language:null,signal});
        if(result?.provider!=='whisper-local'||!Array.isArray(result.segments) || result.segments.length > 1000)fail('原声转写未返回有效本地来源与时间轴');
        let previousEnd = 0, characters = 0;
        const segments = result.segments.map(segment => {
          if (!Number.isFinite(segment?.start) || !Number.isFinite(segment?.end) || segment.start < previousEnd || segment.end <= segment.start || segment.end > duration + 0.01 || typeof segment.text !== 'string' || !segment.text.trim() || segment.text.length > 8000) fail('原声转写时间轴或正文无效');
          previousEnd = segment.end; characters += segment.text.length; if (characters > 60000) fail('原声转写正文超过本地上限');
          return { start: segment.start, end: segment.end, text: segment.text.trim() };
        });
        const transcript=segments.map(s=>`${s.start.toFixed(2)}–${s.end.toFixed(2)}秒：${s.text}`).join('\n');
        content.push({type:'text',text:`素材${index+1}原声的本地语音转写：\n${transcript||'没有识别到口播。'}\n转写可能有同音字错误；没有分析音乐、音效与说话人身份。`});
        metadata.audioTranscribed=true;metadata.transcripts.push({assetId:asset.id,segments,...Object.fromEntries(['provider','model'].filter(key=>typeof result[key]==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,199}$/.test(result[key])&&!(typeof config.speechKey==='string'&&config.speechKey&&result[key].includes(config.speechKey))).map(key=>[key,result[key]]))});
      } else if (isAudio) fail('声音素材没有可解码音轨');
      else content.push({type:'text',text:`素材${index+1}没有音轨，不能虚构原片对白。`});
    }
    return {content,metadata};
  } finally {await Promise.all(temporary.map(path=>unlink(path).catch(()=>{})));}
}
