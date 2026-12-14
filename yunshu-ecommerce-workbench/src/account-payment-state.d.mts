import type { AccountOrder, OrderIntent } from './account-api';
export function accountOrderMatchesIntent(order:AccountOrder|undefined|null,intent:OrderIntent|undefined|null):boolean;
export function mergeAccountOrder(current:AccountOrder|undefined,incoming:AccountOrder):AccountOrder;
export function mergeAccountOrders(cache:Map<string,AccountOrder>,incoming:AccountOrder[]):AccountOrder[];
export function orderCreationRejected(error:unknown):boolean;
