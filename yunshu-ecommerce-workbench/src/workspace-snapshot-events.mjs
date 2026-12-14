// Bounded read-only SSE snapshots. Reconnection only queries the original resource.
const limit=(value,maximum)=>Number.isSafeInteger(value)&&value>0&&value<=maximum;
const streamError=()=>new Error('实时连接暂不可用，将通过查询更新原任务。');
const aborted=signal=>{if(signal?.aborted)throw signal.reason||new DOMException('Aborted','AbortError');};
export async function consumeWorkspaceSnapshotEvents({body,resourceId,parseSnapshot,onSnapshot,signal,maxFrameBytes=4*1024*1024,maxStreamBytes=64*1024*1024}){
  if(typeof resourceId!=='string'||!/^[-A-Za-z0-9_]{1,200}$/.test(resourceId)||typeof parseSnapshot!=='function')throw streamError();
  if(!body?.getReader||typeof onSnapshot!=='function'||!limit(maxFrameBytes,4*1024*1024)||!limit(maxStreamBytes,128*1024*1024))throw streamError();
  const reader=body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true}),encoder=new TextEncoder();
  let buffer='',data=[],event='message',frameBytes=0,pendingBytes=0,scanOffset=0,totalBytes=0,revision=0;
  const cancel=()=>{void reader.cancel().catch(()=>{});};signal?.addEventListener('abort',cancel,{once:true});
  const line=(value,newlineBytes)=>{
    frameBytes+=encoder.encode(value).byteLength+newlineBytes;if(frameBytes>maxFrameBytes)throw streamError();
    if(value===''){
      if(data.length){const payload=data.join('\n');if(event==='snapshot'){const snapshot=parseSnapshot(payload,resourceId,revision);revision=snapshot.revision;aborted(signal);onSnapshot(snapshot);}else if(event==='error')throw streamError();}
      data=[];event='message';frameBytes=0;return;
    }
    if(value.startsWith(':'))return;
    const colon=value.indexOf(':'),key=colon<0?value:value.slice(0,colon);let content=colon<0?'':value.slice(colon+1);if(content.startsWith(' '))content=content.slice(1);
    if(key==='data')data.push(content);else if(key==='event')event=content;
  };
  const parse=final=>{
    let offset=0;const newline=/[\r\n]/g;newline.lastIndex=scanOffset;let match;
    while((match=newline.exec(buffer))){const end=match.index;if(buffer[end]==='\r'&&end===buffer.length-1&&!final){scanOffset=end;break;}const bytes=buffer[end]==='\r'&&buffer[end+1]==='\n'?2:1,value=buffer.slice(offset,end);pendingBytes-=encoder.encode(value).byteLength+bytes;line(value,bytes);offset=end+bytes;newline.lastIndex=offset;scanOffset=offset;}
    if(!match)scanOffset=buffer.length;
    buffer=buffer.slice(offset);scanOffset-=offset;if(frameBytes+pendingBytes>maxFrameBytes)throw streamError();
  };
  const append=value=>{buffer+=value;pendingBytes+=encoder.encode(value).byteLength;};
  try{
    for(;;){aborted(signal);const {done,value}=await reader.read();aborted(signal);if(done){append(decoder.decode());parse(true);return 'ended';}
      totalBytes+=value.byteLength;if(totalBytes>maxStreamBytes)return 'limit';
      append(decoder.decode(value,{stream:true}));parse(false);
    }
  }finally{signal?.removeEventListener('abort',cancel);await reader.cancel().catch(()=>{});reader.releaseLock();}
}
function wait(delay,signal){return new Promise((resolve,reject)=>{if(signal?.aborted){reject(signal.reason);return;}const stop=()=>{clearTimeout(timer);reject(signal.reason);},timer=setTimeout(()=>{signal?.removeEventListener('abort',stop);resolve();},delay);signal?.addEventListener('abort',stop,{once:true});});}
export async function watchWorkspaceSnapshotEvents({path,resourceId,parseSnapshot,fetchImpl,onSnapshot,onDisconnect=()=>{},signal,reconnectMs=1200,waitImpl=wait,maxFrameBytes,maxStreamBytes}){
  if(typeof path!=='string'||!/^\/api\/(?:agent\/sessions|creative\/jobs)\/[-A-Za-z0-9_]{1,200}\/events$/.test(path))throw streamError();if(typeof fetchImpl!=='function'||!Number.isFinite(reconnectMs)||reconnectMs<0||reconnectMs>60000)throw streamError();
  for(;;){if(signal?.aborted)return;let terminal=false;
    try{
      const response=await fetchImpl(path,{method:'GET',headers:{Accept:'text/event-stream'},cache:'no-store',redirect:'error',signal});aborted(signal);
      if(!response.ok||!/^text\/event-stream(?:;|$)/i.test(response.headers.get('content-type')||'')){await response.body?.cancel().catch(()=>{});terminal=[400,401,403,404,405,410].includes(response.status)||response.ok;throw streamError();}
      await consumeWorkspaceSnapshotEvents({body:response.body,resourceId,parseSnapshot,onSnapshot,signal,maxFrameBytes,maxStreamBytes});
      if(signal?.aborted)return;onDisconnect(null);
    }catch(error){if(signal?.aborted)return;onDisconnect(error);if(terminal)return;}
    try{await waitImpl(reconnectMs,signal);}catch{if(signal?.aborted)return;throw streamError();}
  }
}
