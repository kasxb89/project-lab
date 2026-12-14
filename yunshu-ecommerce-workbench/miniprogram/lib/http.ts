import type { Platform } from './platform';
import { SessionStore } from './session';

export class ApiError extends Error {
  constructor(message: string, readonly status = 0, readonly code?: string) { super(message); this.name = 'ApiError'; }
}

export function normalizeApiBaseUrl(value: string, production: boolean): string {
  const match = /^(https?):\/\/(\[[a-fA-F0-9:]+\]|[A-Za-z0-9.-]+)(?::([0-9]{1,5}))?\/?$/.exec(value);
  if (!match || match[3] && (Number(match[3]) < 1 || Number(match[3]) > 65535)) throw new Error('请配置有效的云枢视频后台域名');
  const host = match[2].toLowerCase();
  const local = host === 'localhost' || host === '[::1]' || /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host);
  if (production && (match[1] !== 'https' || local || /^\d+(?:\.\d+){3}$/.test(host) || host.startsWith('['))) throw new Error('体验版和正式版须配置 HTTPS 合法域名');
  if (!production && match[1] === 'http' && !local) throw new Error('HTTP 调试地址仅允许本机或局域网');
  return value.replace(/\/$/, '');
}

export class HttpClient {
  constructor(private readonly platform: Platform, private readonly baseUrl: string,
    private readonly sessions: SessionStore, private readonly timeout = 15000,
    private readonly invalidSession: () => void = () => {}) {}
  request<T>(path: string, options: { method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'; body?: unknown; authenticated?: boolean; query?:Record<string,string|number|boolean> } = {}): Promise<T> {
    if (!/^\/api\/[A-Za-z0-9/_-]+$/.test(path)) return Promise.reject(new ApiError('无效的业务请求地址'));
    const query=Object.entries(options.query||{});
    if(query.length>20||query.some(([key,value])=>!/^\w{1,40}$/.test(key)||/token|secret|password|authorization|credential|code/i.test(key)||!['string','number','boolean'].includes(typeof value)||typeof value==='number'&&!Number.isFinite(value)||String(value).length>2000))return Promise.reject(new ApiError('无效的业务查询参数'));
    const suffix=query.length?'?'+query.map(([key,value])=>encodeURIComponent(key)+'='+encodeURIComponent(String(value))).join('&'):'';
    const session = options.authenticated === false ? undefined : this.sessions.get();
    if (options.authenticated !== false && !session) {
      this.invalidSession();
      return Promise.reject(new ApiError('登录已失效，请重新登录', 401, 'AUTH_SESSION_INVALID'));
    }
    const header: Record<string, string> = { 'Content-Type': 'application/json' };
    if (session) { header.Authorization = 'Bearer ' + session.token; header['X-Workspace-Owner'] = session.ownerId; }
    return new Promise((resolve, reject) => {
      this.platform.request({ url: this.baseUrl + path + suffix, method: options.method || 'GET', data: options.body, header, timeout: this.timeout,
        success: result => {
          if (result.statusCode >= 200 && result.statusCode < 300) {
            if (session && this.sessions.get()?.token !== session.token) { reject(new ApiError('登录身份已改变，请重新打开页面',409,'WORKSPACE_CHANGED')); return; }
            resolve(result.data as T); return;
          }
          const data = result.data && typeof result.data === 'object' ? result.data as Record<string, unknown> : {};
          const code = typeof data.code === 'string' ? data.code : undefined;
          if (session && (result.statusCode === 401 || result.statusCode === 409 && code === 'WORKSPACE_CHANGED')) {
            if (this.sessions.clear(session.token)) this.invalidSession();
          }
          reject(new ApiError(typeof data.error === 'string' ? data.error.slice(0, 200) : '请求失败，请稍后重试', result.statusCode, code));
        },
        fail: () => reject(new ApiError(options.method === 'POST' ? '网络请求未完成，请检查网络后重新操作；请勿连续重复提交' : '暂时无法连接云枢视频，请检查网络后重试', 0, 'NETWORK_ERROR')),
      });
    });
  }
}
