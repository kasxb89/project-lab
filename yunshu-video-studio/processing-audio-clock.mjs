export function processingTimelineDuration({clips,audioTracks}) {
  const duration=clip=>(clip.end-clip.start)/clip.speed;
  return clips.length?clips.reduce((sum,clip)=>sum+duration(clip),0):Math.max(0,...audioTracks.map(clip=>(clip.offset||0)+duration(clip)));
}

/** Audio-only timelines have no video timeupdate event to drive the playhead.
 * The clock follows real elapsed time, re-bases after a user seek, and stops
 * before publishing into a different draft or an unmounted editor.
 */
export function startAudioPreviewClock({duration,position,isCurrent,onTime,onEnded,canAdvance=()=>true,now=()=>performance.now(),requestFrame=callback=>requestAnimationFrame(callback),cancelFrame=id=>cancelAnimationFrame(id)}) {
  if(!Number.isFinite(duration)||duration<=0)return()=>{};
  const clamp=value=>Number.isFinite(value)?Math.max(0,Math.min(duration,value)):0;
  let stopped=false,frame,base=clamp(position()),last=base,started=now();
  const tick=timestamp=>{
    if(stopped||!isCurrent())return;
    const current=clamp(position());
    if(Math.abs(current-last)>.001){base=current;started=timestamp;}
    // A completed native element can provide a verified end after RAF was
    // throttled, so the playhead never waits forever just before that end.
    const advance=canAdvance(current);
    if(typeof advance==='number'&&Number.isFinite(advance)){const next=clamp(advance);base=last=next;started=timestamp;onTime(next);if(next>=duration){stopped=true;onEnded();return;}frame=requestFrame(tick);return;}
    if(!advance){base=current;last=current;started=timestamp;frame=requestFrame(tick);return;}
    const next=clamp(base+Math.max(0,timestamp-started)/1000);last=next;onTime(next);
    if(next>=duration){stopped=true;onEnded();return;}
    frame=requestFrame(tick);
  };
  frame=requestFrame(tick);
  return()=>{stopped=true;if(frame!==undefined)cancelFrame(frame);};
}
