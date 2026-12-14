import type { AccountOffer, RechargePolicy } from './account-api';
export function validRechargePolicy(policy:RechargePolicy|undefined|null):policy is RechargePolicy;
export function rechargeAmount(value:string,policy:RechargePolicy|undefined|null):{amount:number;yuan:string;credits:number}|undefined;
export function rechargeOffer(value:string,policy:RechargePolicy|undefined|null):AccountOffer|undefined;
