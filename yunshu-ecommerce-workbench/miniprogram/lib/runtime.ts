import { config } from '../config';
import { AuthClient } from './auth';
import { HttpClient, normalizeApiBaseUrl } from './http';
import { SessionStore } from './session';
import { WorkspaceApi } from './workspace';

let auth: AuthClient | undefined;
let workspace: WorkspaceApi | undefined;
let setupError = '';
try {
  const env = wx.getAccountInfoSync().miniProgram.envVersion;
  const baseUrl = normalizeApiBaseUrl(config.apiBaseUrl, env !== 'develop');
  const sessions = new SessionStore(wx, baseUrl);
  const http = new HttpClient(wx, baseUrl, sessions, config.requestTimeoutMs, () => auth?.invalidate());
  auth = new AuthClient(wx, http, sessions);
  workspace = new WorkspaceApi(wx,http,sessions,baseUrl,()=>auth?.invalidate());
} catch (error) { setupError = error instanceof Error ? error.message : '云枢视频配置暂不可用'; }

export function getAuth(): AuthClient {
  if (!auth) throw new Error(setupError || '云枢视频暂不可用');
  return auth;
}
export function configurationError(): string { return setupError; }
export function getWorkspace():WorkspaceApi {
  if(!workspace)throw new Error(setupError||'云枢视频暂不可用');
  return workspace;
}
