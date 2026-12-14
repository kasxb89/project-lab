import type { AuthStatus, Platform, Profile } from './platform';
import { ApiError, HttpClient } from './http';
import { SessionStore, validSession } from './session';

export interface AuthState {
  initialized: boolean; checking: boolean; busy: boolean; authenticated: boolean;
  wechatConfigured: boolean; otpConfigured: boolean; ownerId: string; expiresAt: string;
  profile: Profile | null; error: string;
}
interface LoginResponse { authenticated: boolean; tokenType: string; token: string; ownerId: string; expiresAt: string; }
type Listener = (state: AuthState) => void;
const message = (error: unknown): string => error instanceof Error ? error.message : '操作未完成，请稍后重试';

export class AuthClient {
  private state: AuthState = { initialized: false, checking: false, busy: false, authenticated: false, wechatConfigured: false, otpConfigured: false, ownerId: '', expiresAt: '', profile: null, error: '' };
  private readonly listeners = new Set<Listener>();
  private revision = 0;
  private pending?: Promise<void>;
  constructor(private readonly platform: Platform, private readonly http: HttpClient, private readonly sessions: SessionStore) {}
  snapshot(): AuthState { return { ...this.state }; }
  subscribe(listener: Listener): () => void { this.listeners.add(listener); listener(this.snapshot()); return () => this.listeners.delete(listener); }
  private publish(update: Partial<AuthState>): void { this.state = { ...this.state, ...update }; for (const listener of this.listeners) listener(this.snapshot()); }
  invalidate(): void {
    this.revision++;
    this.publish({ authenticated: false, ownerId: '', expiresAt: '', profile: null, error: '登录已失效，请重新登录' });
  }
  async restore(): Promise<void> {
    if (this.state.checking || this.state.busy) return;
    const revision = ++this.revision;
    this.publish({ checking: true, error: '' });
    const session = this.sessions.get();
    if (!session) this.publish({ authenticated: false, ownerId: '', expiresAt: '', profile: null });
    try {
      const status = await this.http.request<AuthStatus>('/api/auth/status', { authenticated: !!session });
      if (revision !== this.revision) return;
      this.publish({ wechatConfigured: status.wechat?.configured === true, otpConfigured: status.configured === true });
      if (!session || !status.authenticated || status.ownerId !== session.ownerId) {
        if (session) this.sessions.clear(session.token);
        this.publish({ authenticated: false, ownerId: '', expiresAt: '', profile: null });
      } else {
        const profile = await this.http.request<Profile>('/api/auth/profile');
        if (revision !== this.revision) return;
        if (!profile.authenticated || profile.ownerId !== session.ownerId) {
          this.sessions.clear(session.token); this.invalidate();
          throw new ApiError('账号状态已改变，请重新登录', 401);
        }
        this.publish({ authenticated: true, ownerId: session.ownerId, expiresAt: session.expiresAt, profile });
      }
    } catch (error) {
      if (revision === this.revision) this.publish({ error: message(error) });
    } finally {
      // A 401 invalidates the revision, but must still finish this check.
      this.publish({ initialized: true, checking: false });
    }
  }
  private exclusive(action: () => Promise<void>): Promise<void> {
    if (this.pending) return this.pending;
    this.publish({ busy: true, error: '' });
    const pending = action().catch(error => { this.publish({ error: message(error) }); throw error; }).finally(() => {
      if (this.pending === pending) this.pending = undefined;
      this.publish({ busy: false });
    });
    this.pending = pending; return pending;
  }
  private wxCode(): Promise<string> {
    return new Promise((resolve, reject) => this.platform.login({ timeout: 10000,
      success: result => typeof result.code === 'string' && result.code ? resolve(result.code) : reject(new ApiError('未取得微信登录凭证，请重新点击登录')),
      fail: () => reject(new ApiError('微信登录未完成，请重新点击登录')),
    }));
  }
  private async acceptLogin(result: LoginResponse): Promise<void> {
    if (result.authenticated !== true || result.tokenType !== 'Bearer' || !validSession(result, Date.now())) throw new ApiError('后台返回的登录会话无效，请重试');
    this.sessions.save({ token: result.token, ownerId: result.ownerId, expiresAt: result.expiresAt });
    this.publish({ initialized: true, authenticated: true, ownerId: result.ownerId, expiresAt: result.expiresAt, profile: null });
    try {
      const profile = await this.http.request<Profile>('/api/auth/profile');
      if (this.sessions.get()?.token === result.token && profile.authenticated && profile.ownerId === result.ownerId) this.publish({ profile });
    } catch (error) {
      if (this.sessions.get()?.token === result.token) this.publish({ error: message(error) });
    }
  }
  login(agreementAccepted: boolean): Promise<void> {
    if (agreementAccepted !== true) return Promise.reject(new ApiError('请先阅读并同意用户协议和隐私政策'));
    return this.exclusive(async () => {
      this.revision++;
      const code = await this.wxCode();
      const result = await this.http.request<LoginResponse>('/api/auth/wechat/login', { method: 'POST', authenticated: false, body: { code, agreementAccepted: true } });
      await this.acceptLogin(result);
    });
  }
  sendCode(channel: 'phone' | 'email', destination: string): Promise<{ challengeId: string; expiresIn: number; retryAfter: number }> {
    return this.http.request('/api/auth/code', { method: 'POST', authenticated: false, body: { channel, destination } });
  }
  verifyCode(challengeId: string, code: string, agreementAccepted: boolean): Promise<void> {
    if (agreementAccepted !== true) return Promise.reject(new ApiError('请先阅读并同意用户协议和隐私政策'));
    return this.exclusive(async () => {
      this.revision++;
      const result = await this.http.request<LoginResponse>('/api/auth/verify', { method: 'POST', authenticated: false, body: { challengeId, code, agreementAccepted: true, sessionType: 'bearer' } });
      await this.acceptLogin(result);
    });
  }
  linkWechat(agreementAccepted: boolean): Promise<void> {
    if (agreementAccepted !== true) return Promise.reject(new ApiError('请先阅读并同意用户协议和隐私政策'));
    if (!this.state.authenticated) return Promise.reject(new ApiError('请先登录已有账号'));
    return this.exclusive(async () => {
      const session = this.sessions.get();
      if (!session) throw new ApiError('登录已失效，请重新登录');
      const code = await this.wxCode();
      const profile = await this.http.request<Profile>('/api/auth/wechat/link', { method: 'POST', body: { code, agreementAccepted: true } });
      if (this.sessions.get()?.token === session.token && profile.authenticated && profile.ownerId === session.ownerId) this.publish({ profile });
      else throw new ApiError('账号状态已改变，请重新登录');
    });
  }
  logout(): Promise<void> {
    return this.exclusive(async () => {
      this.revision++;
      const session = this.sessions.get();
      if (session) {
        try { await this.http.request('/api/auth/logout', { method: 'POST', body: {} }); }
        catch (error) { if (!(error instanceof ApiError) || error.status !== 401) throw error; }
        this.sessions.clear(session.token);
      }
      this.publish({ authenticated: false, ownerId: '', expiresAt: '', profile: null });
    });
  }
}
