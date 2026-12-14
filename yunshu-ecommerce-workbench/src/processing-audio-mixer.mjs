/** One WebAudio source per actual media element, shared only inside this editor. */
export function createProcessingAudioMixer({createContext=()=>{const Audio=globalThis.AudioContext||globalThis.webkitAudioContext;return Audio?new Audio():null;}}={}) {
  let context=null,closed=false;
  const cache=new WeakMap(),active=new Set();
  const connect=record=>{
    if(!context)return;
    if(!record.source){record.source=context.createMediaElementSource(record.element);record.gain=context.createGain();}
    if(!record.connected){record.source.connect(record.gain);record.gain.connect(context.destination);record.connected=true;}
    record.element.volume=1;record.gain.gain.value=record.volume;
  };
  const setVolume=(element,value)=>{
    if(!element)return;if(closed){element.pause();return;}
    const volume=Number.isFinite(value)?Math.max(0,Math.min(2,value)):0;
    let record=cache.get(element);if(!record){record={element,volume,connected:false};cache.set(element,record);}record.volume=volume;active.add(record);
    if(context)connect(record);else element.volume=Math.min(1,volume);
  };
  const activate=async()=>{
    if(closed)return false;
    if(!context)context=createContext();
    if(!context){if([...active].some(record=>record.volume>1))throw new Error('当前浏览器不支持超过100%的试听音量，请调低音量或使用支持Web Audio的浏览器');return false;}
    for(const record of active)connect(record);
    if(context.state==='closed')throw new Error('音频播放上下文已关闭，请重新打开剪辑台');
    if(context.state!=='running')await context.resume();
    return !closed;
  };
  const release=element=>{
    const record=element&&cache.get(element);if(!record)return;
    element.pause();if(record.connected){record.source.disconnect();record.gain.disconnect();record.connected=false;}active.delete(record);
  };
  const close=()=>{
    if(closed)return;closed=true;
    for(const record of active){record.element.pause();if(record.connected){record.source.disconnect();record.gain.disconnect();record.connected=false;}}active.clear();
    if(context&&context.state!=='closed')void context.close().catch(()=>{});
  };
  return {setVolume,activate,release,close,ready:()=>!closed&&(!context||context.state==='running')};
}
