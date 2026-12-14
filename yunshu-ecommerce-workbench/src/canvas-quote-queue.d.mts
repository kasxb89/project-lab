import type {CreativeQuote} from './account-api';
import type {QuoteDisplayContext} from './quote-display-context.mjs';
export interface CanvasQuoteReview {id:string;title:string;quote:CreativeQuote;context?:QuoteDisplayContext;}
export function createCanvasQuoteQueue(onChange:(reviews:CanvasQuoteReview[])=>void):{request(title:string,quote:CreativeQuote,context?:QuoteDisplayContext):Promise<CreativeQuote|undefined>;approve(id:string):boolean;refresh(id:string):boolean;cancel(reason?:Error):void;};
