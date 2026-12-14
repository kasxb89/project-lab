export const TIMELINE_LABEL_WIDTH=88;
export const TIMELINE_ORIGIN=TIMELINE_LABEL_WIDTH+20;

export const timelinePixelsPerSecond=(width,span,zoom=1,origin=TIMELINE_ORIGIN)=>Math.max(20,(width-origin)/Math.max(1,span))*zoom;
export const timelinePosition=(time,pixelsPerSecond,origin=TIMELINE_ORIGIN)=>origin+time*pixelsPerSecond;
export const timelineTimeAt=(clientX,left,scrollLeft,pixelsPerSecond,origin=TIMELINE_ORIGIN)=>Math.max(0,(clientX-left+scrollLeft-origin)/pixelsPerSecond);
export const timelineDragDelta=(clientX,initialClientX,pixelsPerSecond)=>(clientX-initialClientX)/pixelsPerSecond;
