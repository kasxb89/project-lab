import type { AuthSession, Platform } from './platform';

export function validSession(value: unknown, now: number): value is AuthSession {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<AuthSession>;
  return typeof item.token === 'string' && /^ysmp_[A-Za-z0-9_-]{43}$/.test(item.token) &&
    typeof item.ownerId === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(item.ownerId) &&
    typeof item.expiresAt === 'string' && Number.isFinite(Date.parse(item.expiresAt)) && Date.parse(item.expiresAt) > now;
}

export class SessionStore {
  private value?: AuthSession;
  private readonly key: string;
  constructor(private readonly platform: Platform, apiBaseUrl: string, private readonly now = Date.now) {
    this.key = 'yunshu.mp.session.v1:' + apiBaseUrl;
    const saved = platform.getStorageSync(this.key);
    if (validSession(saved, now())) this.value = { token: saved.token, ownerId: saved.ownerId, expiresAt: saved.expiresAt };
    else if (saved) platform.removeStorageSync(this.key);
  }
  get(): AuthSession | undefined {
    if (this.value && !validSession(this.value, this.now())) this.clear();
    return this.value ? { ...this.value } : undefined;
  }
  save(value: AuthSession): void {
    if (!validSession(value, this.now())) throw new Error('后台返回的登录会话无效，请重新登录');
    const saved = { token: value.token, ownerId: value.ownerId, expiresAt: value.expiresAt };
    this.platform.setStorageSync(this.key, saved);
    this.value = saved;
  }
  clear(expectedToken?: string): boolean {
    if (expectedToken !== undefined && this.value?.token !== expectedToken) return false;
    this.value = undefined;
    // Authentication must fail closed even when a device reports a cache error.
    try { this.platform.removeStorageSync(this.key); }
    catch { try { this.platform.setStorageSync(this.key, null); } catch { /* Memory stays signed out; the server rejects revoked/expired tokens. */ } }
    return true;
  }
}
