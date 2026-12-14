export const TIMELINE_LABEL_WIDTH:88;
export const TIMELINE_ORIGIN:number;
export function timelinePixelsPerSecond(width:number,span:number,zoom?:number,origin?:number):number;
export function timelinePosition(time:number,pixelsPerSecond:number,origin?:number):number;
export function timelineTimeAt(clientX:number,left:number,scrollLeft:number,pixelsPerSecond:number,origin?:number):number;
export function timelineDragDelta(clientX:number,initialClientX:number,pixelsPerSecond:number):number;
