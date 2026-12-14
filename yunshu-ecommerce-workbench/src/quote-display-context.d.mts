export interface QuoteParameterRow {key:string;label:string;value:string;}
export interface QuoteDisplayContext {modelId?:string;modelName?:string;receivedAt:number;parameters:QuoteParameterRow[];referenceCount?:number;mock:boolean;timeLabel:string;sourceLabel:string;}
export const QUOTE_DISPLAY_TTL_MS:number;
export function quoteParameterRows(settings?:Record<string,any>,tool?:string,model?:{paramSchema?:Record<string,any>}):QuoteParameterRow[];
export function quoteDisplayExpired(receivedAt?:number,now?:number):boolean;
export function quoteTimeLabel(value?:number|string):string|undefined;
export function buildQuoteDisplayContext(options?:{request?:Record<string,any>;quote?:Record<string,any>;model?:{id?:string;name?:string;paramSchema?:Record<string,any>};receivedAt?:number;mock?:boolean}):QuoteDisplayContext;
