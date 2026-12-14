import type { RoleRegistrationView } from './role-registration-api';

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem' | 'removeItem'>;
export interface RegistrationIntent { roleId:string; requestId:string; }
export interface RegistrationTicket { roleId:string; epoch:number; read?:number; requestId?:string; }
const requestPattern = /^[A-Za-z0-9_-]{8,128}$/;
const rejectedCodes = new Set(['ROLE_REGISTRATION_UNAVAILABLE','ROLE_AUTHORIZATION_REQUIRED','INVALID_ROLE_MATERIAL','INVALID_IDEMPOTENCY_KEY','CREDIT_QUOTE_CHANGED','INSUFFICIENT_CREDITS','ROLE_REGISTRATION_EXISTS','ROLE_REGISTRATION_BUSY','IDEMPOTENCY_CONFLICT','NOT_FOUND','WORKSPACE_CHANGED']);
export function registrationRejected(error:unknown) {
  if (!error || typeof error !== 'object' || !('status' in error)) return false;
  const value = error as {status:number;code?:string};
  return [400,401,402,403,404,413,422,429].includes(value.status) || rejectedCodes.has(value.code || '');
}

/** One page's owner is fixed by workspaceStorageKey. An intent survives a modal
 * close/reload; only an authoritative response for that exact request removes it. */
export class RoleRegistrationState {
  roleId = '';
  job:RoleRegistrationView|null = null;
  intent:RegistrationIntent|null = null;
  private epoch = 0;
  private read = 0;
  private storage:Storage;
  private key:(roleId:string)=>string;
  constructor(storage:Storage, key:(roleId:string)=>string) { this.storage=storage; this.key=key; }
  private load(roleId:string):RegistrationIntent|null {
    if (!roleId) return null;
    const raw = this.storage.getItem(this.key(roleId));
    if (!raw) return null;
    try { const value = JSON.parse(raw); if (value.roleId === roleId && requestPattern.test(value.requestId)) return {roleId,requestId:value.requestId}; } catch { /* Previous versions stored the request ID alone. */ }
    return requestPattern.test(raw) ? {roleId,requestId:raw} : null;
  }
  private clearIntent() {
    if (this.intent && this.load(this.intent.roleId)?.requestId === this.intent.requestId) this.storage.removeItem(this.key(this.intent.roleId));
    this.intent = null;
  }
  select(roleId:string) {
    if (roleId === this.roleId) return false;
    this.roleId = roleId; this.job = null; this.intent = this.load(roleId); this.epoch++; this.read++;
    return true;
  }
  ticket():RegistrationTicket { return {roleId:this.roleId,epoch:this.epoch}; }
  valid(ticket:RegistrationTicket) { return ticket.roleId === this.roleId && ticket.epoch === this.epoch; }
  beginRead():RegistrationTicket { return {...this.ticket(),read:++this.read}; }
  acceptRead(ticket:RegistrationTicket, value:RoleRegistrationView|null) {
    if (!this.valid(ticket) || ticket.read !== this.read || value && value.roleId !== this.roleId) return false;
    if (this.intent && (!value || value.clientRequestId !== this.intent.requestId)) return false;
    if (this.job && (!value || value.id === this.job.id && value.updatedAt < this.job.updatedAt || value.id !== this.job.id && value.createdAt < this.job.createdAt)) return false;
    if (this.intent) { this.clearIntent(); this.epoch++; }
    this.job = value; return true;
  }
  beginSubmission(requestId:string):RegistrationTicket {
    if (!this.roleId || !requestPattern.test(requestId)) throw new Error('角色提交标识无效');
    const existing = this.load(this.roleId);
    if (existing) { this.intent = existing; this.job = null; this.epoch++; throw new Error('请先核对原角色提交，避免重复创建和扣费'); }
    const intent = {roleId:this.roleId,requestId};
    this.storage.setItem(this.key(this.roleId),JSON.stringify(intent));
    if (this.load(this.roleId)?.requestId !== requestId) throw new Error('无法保存角色提交标识，请检查浏览器存储后重试');
    this.intent = intent; this.job = null; this.epoch++;
    return {...this.ticket(),requestId};
  }
  acceptSubmission(ticket:RegistrationTicket, value:RoleRegistrationView) {
    if (!this.valid(ticket) || value.roleId !== ticket.roleId || value.clientRequestId !== ticket.requestId) return false;
    this.clearIntent(); this.job = value; this.epoch++; return true;
  }
  rejectSubmission(ticket:RegistrationTicket, error:unknown) {
    if (!this.valid(ticket)) return false;
    if (registrationRejected(error)) { this.clearIntent(); this.epoch++; }
    return true;
  }
  acceptAction(ticket:RegistrationTicket, value:RoleRegistrationView) {
    if (!this.valid(ticket) || value.roleId !== this.roleId || this.job && value.clientRequestId !== this.job.clientRequestId) return false;
    this.job = value; this.epoch++; return true;
  }
}
