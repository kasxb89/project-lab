import { constants } from 'node:fs';
import { open, readFile, writeFile, mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { findFfmpeg } from './media-files.mjs';
import { HttpError } from '../validation.mjs';

const run = promisify(execFile);
const UUID = /^[a-f0-9-]{36}$/;
const audio = asset => asset?.mime?.startsWith('audio/');
const video = asset => asset?.mime?.startsWith('video/');
const invalid = message => { throw new HttpError(400, message, 'INVALID_VOICE_CONVERSION'); };
export function validateVoiceConversion(input, store) {
  if (input?.tool !== 'voice-convert' || !Array.isArray(input.assetIds) || input.assetIds.length !== 2 || new Set(input.assetIds).size !== 2) invalid('换音色需要一份原视频或音频，以及一份参考录音。');
  const assets = input.assetIds.map(id => typeof id === 'string' && UUID.test(id) ? store.assets.get(id) : null);
  if (assets.some(asset => !asset || asset.archived || !(audio(asset) || video(asset)))) invalid('换音色素材不存在，或不是视频、音频。');
  const settings = input.settings || {};
  const sourceId = settings.sourceId || (assets.filter(video).length === 1 ? assets.find(video).id : undefined);
  const referenceAudioId = settings.referenceAudioId || assets.find(asset => asset.id !== sourceId)?.id;
  if (!sourceId || sourceId === referenceAudioId || !assets.some(asset => asset.id === sourceId) || !assets.some(asset => asset.id === referenceAudioId && audio(asset))) invalid('请选择原素材与参考录音；两份音频不能仅按上传顺序判断。');
  if (settings.authorizationConfirmed !== true) invalid('请确认你有权使用参考录音。');
  for (const [key, maximum] of [['referenceText',2000],['sourceText',1000]]) if (settings[key] !== undefined && (typeof settings[key] !== 'string' || settings[key].length > maximum)) invalid('录音逐字稿或原台词过长。');
  if (settings.language !== undefined && !['Chinese','English','Auto','chinese','english','auto'].includes(settings.language)) invalid('请选择中文、英文或自动语言。');
  return {tool:'voice-convert',prompt:'',assetIds:[...input.assetIds],settings:{sourceId,referenceAudioId,referenceText:settings.referenceText?.trim() || '',sourceText:settings.sourceText?.trim() || '',language:settings.language || 'Chinese',authorizationConfirmed:true}};
}
function tempo(rate) { const parts=[]; while(rate>2){parts.push('atempo=2');rate/=2;} while(rate<.5){parts.push('atempo=0.5');rate/=.5;} parts.push('atempo='+rate.toFixed(6)); return parts.join(','); }
async function safeBytes(path, maximum) { const file=await open(path,constants.O_RDONLY|(constants.O_NOFOLLOW||0));try{const details=await file.stat();if(!details.isFile()||!details.size||details.size>maximum)invalid('媒体文件为空、过大或不是普通文件。');return await file.readFile();}finally{await file.close();} }
async function probe(ffmpeg,path,signal) { let stderr;try{({stderr}=await run(ffmpeg,['-nostdin','-hide_banner','-i',path],{signal,timeout:10000,maxBuffer:1024*1024}));}catch(error){signal?.throwIfAborted();stderr=error.stderr;}const match=/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr||'');const duration=match?Number(match[1])*3600+Number(match[2])*60+Number(match[3]):undefined;if(!duration||! /Audio:/.test(stderr||''))invalid('源素材需要可解码的有效音轨。');return {duration,video:/Video:/.test(stderr),width:Number(/Video:[^\n]*?[ ,](\d{1,5})x(\d{1,5})(?:[ ,]|$)/.exec(stderr)?.[1])||undefined,height:Number(/Video:[^\n]*?[ ,](\d{1,5})x(\d{1,5})(?:[ ,]|$)/.exec(stderr)?.[2])||undefined}; }

/** Real local ASR → cloned-voice TTS. Replaces the complete audio track. */
export async function executeVoiceConversion(task,{store,provider,dataDir,signal,onProgress=async()=>{},onOutput=async()=>{},config={}}) {
  const input=validateVoiceConversion(task,store),speech=provider?.speech,speechInfo=speech?.info();
  if(!speechInfo?.configured)throw new HttpError(503,'换音色需要启动声音服务。','SPEECH_NOT_CONFIGURED');
  signal?.throwIfAborted();await mkdir(join(dataDir,'outputs'),{recursive:true});const temporary=await mkdtemp(join(dataDir,'outputs','.voice-convert-'));
  let voice,publishedId,publishedPath;
  const ffmpeg=await findFfmpeg(config.ffmpegPath||provider?.config?.ffmpegPath);
  const command=args=>run(ffmpeg,['-nostdin','-hide_banner','-loglevel','error',...args],{signal,timeout:120000,maxBuffer:1024*1024});
  try {
    await onProgress(3,'检查原声音轨与参考录音');
    const source=store.assets.get(input.settings.sourceId),reference=store.assets.get(input.settings.referenceAudioId);
    const sourcePath=join(temporary,'source'),referencePath=join(temporary,'reference');
    await writeFile(sourcePath,await safeBytes(join(dataDir,'assets',source.id),200*1024*1024),{mode:0o600});await writeFile(referencePath,await safeBytes(join(dataDir,'assets',reference.id),20*1024*1024),{mode:0o600});
    const details=await probe(ffmpeg,sourcePath,signal),refDetails=await probe(ffmpeg,referencePath,signal);
    if(details.duration>120.01)invalid('换音色的原素材需不超过120秒。');if(refDetails.duration<3||refDetails.duration>30.01)invalid('参考录音需为3–30秒。');
    const refWav=join(temporary,'reference.wav'),sourceWav=join(temporary,'source.wav');
    await command(['-y','-i',referencePath,'-vn','-ac','1','-ar','16000',refWav]);
    const refBytes=await readFile(refWav);let referenceText=input.settings.referenceText;
    if(!referenceText){await onProgress(8,'转写参考录音');referenceText=(await speech.transcribe({audio:{bytes:refBytes,mime:'audio/wav',name:'reference.wav'},language:null,signal})).text.trim();}
    if(!referenceText||referenceText.length>2000)invalid('参考录音无法获得有效逐字稿，请填写后重试。');
    let segments,sourceTranscript;
    if(input.settings.sourceText)segments=[{start:0,end:details.duration,text:input.settings.sourceText}];
    else {await onProgress(15,'识别原素材台词和时间');await command(['-y','-i',sourcePath,'-vn','-ac','1','-ar','16000',sourceWav]);const transcript=await speech.transcribe({audio:{bytes:await readFile(sourceWav),mime:'audio/wav',name:'source.wav'},language:null,signal});segments=transcript.segments;sourceTranscript={text:transcript.text,provider:transcript.provider,model:transcript.model};}
    if(!segments?.length||segments.length>30||segments.some(segment=>!Number.isFinite(segment.start)||!Number.isFinite(segment.end)||segment.start<0||segment.end<=segment.start||segment.end>details.duration+.04||!segment.text?.trim()||segment.text.length>1000))invalid('原台词为空、超过30段或单段过长，请先裁剪素材或填写台词。');
    await onProgress(22,'建立本次换音色的临时音色');voice=await speech.createVoice({name:'换音色临时音色',reference:{bytes:refBytes,mime:'audio/wav',name:'reference.wav'},referenceText,language:input.settings.language,authorizationConfirmed:true,signal});
    const inputs=[],filters=[],generations=[],sampleRate=24000;
    for(const [index,segment] of segments.entries()){
      signal?.throwIfAborted();await onProgress(25+Math.floor(index/segments.length*55),`用参考音色生成台词 ${index+1}/${segments.length}`);
      const generated=await speech.generate({voiceId:voice.id,text:segment.text,language:input.settings.language,signal});const window=segment.end-segment.start;
      if(!(generated.bytes instanceof Uint8Array)||!generated.bytes.length||generated.bytes.length>20*1024*1024)throw new HttpError(503,'声音服务未返回有效配音文件。','INVALID_VOICE_OUTPUT');
      const path=join(temporary,`${index}.wav`);await writeFile(path,generated.bytes,{mode:0o600});const actual=await probe(ffmpeg,path,signal);
      if(actual.video||!Number.isFinite(generated.duration)||Math.abs(actual.duration-generated.duration)>.1)throw new HttpError(503,'声音服务返回的配音时长与实际文件不一致。','INVALID_VOICE_OUTPUT');
      if(actual.duration/window>4||actual.duration/window<.25)invalid('新配音与原台词时长相差过大，请调整台词或片段后重试。');
      inputs.push('-i',path);generations.push({text:segment.text,provider:generated.provider||speechInfo.provider,model:generated.model||speechInfo.model,duration:actual.duration,windowSeconds:window,tempoRate:actual.duration/window});
      // Bound padding and trimming by samples. FFmpeg 9 can fail to terminate
      // with nested unlimited apad, and time-based trim after a tempo/delay
      // chain can discard the delayed speech or shorten the output timeline.
      const windowSamples=Math.max(1,Math.round(window*sampleRate)),startSamples=Math.round(segment.start*sampleRate);
      filters.push(`[${index}:a]aresample=${sampleRate},asetpts=N/SR/TB,${tempo(actual.duration/window)},apad=whole_len=${windowSamples},atrim=end_sample=${windowSamples},asetpts=N/SR/TB,adelay=${startSamples}S:all=1[a${index}]`);
    }
    await onProgress(83,'对齐台词时间并合成新声音轨');
    const totalSamples=Math.round(details.duration*sampleRate);
    const mixed=join(temporary,'converted.wav');filters.push(segments.map((_,index)=>`[a${index}]`).join('')+`amix=inputs=${segments.length}:duration=longest:normalize=0,apad=whole_len=${totalSamples},atrim=end_sample=${totalSamples},asetpts=N/SR/TB[out]`);
    await command(['-y',...inputs,'-filter_complex',filters.join(';'),'-map','[out]','-ac','1','-ar',String(sampleRate),mixed]);
    let outputPath=mixed,mime='audio/wav',kind='audio',name='换音色.wav';
    if(details.video){await onProgress(90,'保留原画面，替换原声音轨');outputPath=join(temporary,'converted.mp4');await command(['-y','-i',sourcePath,'-i',mixed,'-map','0:v:0','-map','1:a:0','-c:v','libx264','-preset','fast','-crf','18','-pix_fmt','yuv420p','-c:a','aac','-t',String(details.duration),'-movflags','+faststart',outputPath]);mime='video/mp4';kind='reference';name='换音色.mp4';}
    const final=await probe(ffmpeg,outputPath,signal);if(Math.abs(final.duration-details.duration)>.12||final.video!==details.video)throw new HttpError(503,'换音色输出时长或画面验证失败。','INVALID_VOICE_OUTPUT');
    const id=crypto.randomUUID(),bytes=await readFile(outputPath);if(!bytes.length||bytes.length>200*1024*1024)throw new HttpError(503,'换音色输出文件为空或过大。','INVALID_VOICE_OUTPUT');publishedPath=join(dataDir,'assets',id);await writeFile(publishedPath,bytes,{mode:0o600,flag:'wx'});signal?.throwIfAborted();
    const asset={id,kind,mime,name,size:bytes.length,duration:final.duration,width:final.width,height:final.height,url:`/api/assets/${id}/file`,source:'generated',tool:'voice-convert',taskId:task.id,createdAt:new Date().toISOString(),alias:'@'+(details.video?'视频':'音频')+(1+Math.max(0,...[...store.assets.values()].filter(item=>item.kind===kind).map(item=>Number(item.alias?.match(/(\d+)$/)?.[1])||0))),processing:{method:'asr-tts-voice-conversion',tool:'voice-convert',sourceAssetIds:input.assetIds,label:`${speechInfo.provider||'声音模型'} 音色重配`}};
    store.assets.set(id,asset);publishedId=id;await store.persist();await onOutput(asset);signal?.throwIfAborted();return {outputs:[asset],metadata:{method:'asr-tts-voice-conversion',audioTrackReplaced:true,backgroundMusicPreserved:false,lipSync:false,sourceTextProvided:!!input.settings.sourceText,referenceTextProvided:!!input.settings.referenceText,sourceTranscript,generations,segments:segments.map(segment=>({...segment})),duration:final.duration}};
  } catch(error) {if(publishedId){store.assets.delete(publishedId);await store.persist().catch(()=>{});}if(publishedPath)await rm(publishedPath,{force:true}).catch(()=>{});throw error;
  } finally {if(voice?.id)await speech.deleteVoice(voice.id).catch(()=>{});await rm(temporary,{recursive:true,force:true});}
}
