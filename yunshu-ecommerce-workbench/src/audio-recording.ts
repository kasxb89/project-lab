export interface AudioCapture {
  stop: () => void;
  cancel: () => void;
}

interface CaptureOptions {
  acquire: () => Promise<MediaStream>;
  Recorder: typeof MediaRecorder;
  onElapsed?: (seconds:number) => void;
  onResult: (file:File) => void;
  onError: (error:Error) => void;
  now?: () => number;
  every?: (callback:()=>void,ms:number) => ReturnType<typeof setInterval>;
  clear?: (timer:ReturnType<typeof setInterval>) => void;
}

/** The microphone remains active only until stop/cancel/error or 30 seconds. */
export async function startAudioCapture({acquire,Recorder,onElapsed,onResult,onError,now=Date.now,every=setInterval,clear=clearInterval}:CaptureOptions):Promise<AudioCapture> {
  const media=await acquire();let device:MediaRecorder;
  try {
    const mime=['audio/webm;codecs=opus','audio/webm','audio/mp4','audio/ogg;codecs=opus'].find(value=>Recorder.isTypeSupported(value));
    device=new Recorder(media,mime?{mimeType:mime}:undefined);
  } catch(reason) {media.getTracks().forEach(track=>track.stop());throw reason;}
  const chunks:Blob[]=[];let discarded=false,cleaned=false,finished=false;let timer:ReturnType<typeof setInterval>|undefined;
  const cleanup=()=>{if(cleaned)return;cleaned=true;if(timer!==undefined)clear(timer);media.getTracks().forEach(track=>track.stop());};
  const stop=()=>{if(device.state==='recording')device.stop();};
  const cancel=()=>{discarded=true;stop();cleanup();};
  device.ondataavailable=event=>{if(event.data.size)chunks.push(event.data);};
  device.onerror=()=>{if(finished)return;finished=true;discarded=true;stop();cleanup();onError(new Error('录音中断，请检查麦克风后重录。'));};
  device.onstop=()=>{
    cleanup();if(finished||discarded)return;finished=true;
    if(!chunks.length){onError(new Error('录音为空，请检查麦克风后重录。'));return;}
    const mime=(device.mimeType||'audio/webm').split(';')[0],suffix=mime.includes('mp4')?'m4a':mime.includes('ogg')?'ogg':'webm';
    onResult(new File(chunks,`角色朗读-${new Date().toISOString().replace(/[:.]/g,'-')}.${suffix}`,{type:mime}));
  };
  const started=now();
  try {device.start(250);timer=every(()=>{const elapsed=Math.min(30,(now()-started)/1000);onElapsed?.(elapsed);if(elapsed>=30)stop();},100);}
  catch(reason){discarded=true;cleanup();throw reason;}
  return {stop,cancel};
}

export function validateRoleRecordingDuration(seconds:number):void {
  if(!Number.isFinite(seconds)||seconds<3)throw new Error('录音不足 3 秒，请朗读至少 10 秒后重录。');
  if(seconds>30.5)throw new Error('录音超过 30 秒，请重新录制。');
}
