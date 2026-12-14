import type { AccountOrder } from './account-api';
export interface PaymentPresentation {expired:boolean;error?:string;qrText?:string;qrImage?:string;checkoutUrl?:string;form?:{action:string;method:'POST';fields:Record<string,string>};expiresAtMs?:number;secondsRemaining?:number;}
export function paymentPresentation(order:AccountOrder|null|undefined,nowMs?:number):PaymentPresentation;
