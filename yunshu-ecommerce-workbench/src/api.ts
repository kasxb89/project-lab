import type { Asset, AssetKind, Job, Project, ProviderInfo } from '../shared/types';
import { workspaceFetch } from './workspace-client.mjs';
import { productionResponse } from './production-response.mjs';
async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await workspaceFetch('/api' + path, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '请求失败，请稍后重试');
  return productionResponse('/api' + path, data) as T;
}
const json = (body: unknown): RequestInit => ({ headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
export const api = {
  providers: () => request<ProviderInfo>('/providers'),
  assets: () => request<Asset[]>('/assets'),
  projects: () => request<Project[]>('/projects'),
  project: (id: string) => request<Project>('/projects/' + id),
  create: (data: Partial<Project> = {}) => request<Project>('/projects', { method: 'POST', ...json(data) }),
  save: (id: string, data: Partial<Project>) => request<Project>('/projects/' + id, { method: 'PATCH', ...json(data) }),
  jobs: () => request<Job[]>('/jobs'),
  job: (id: string) => request<Job>('/jobs/' + id),
  analyze: (id: string) => request<Job>('/projects/' + id + '/analyze', { method: 'POST' }),
  generate: (id: string, operation?: { phase: 'images' | 'videos' | 'compose' | 'all'; sceneId?: string }) => request<Job>('/projects/' + id + '/generate', { method: 'POST', ...(operation ? json(operation) : {}) }),
  cancel: (id: string) => request<Job>('/jobs/' + id + '/cancel', { method: 'POST' }),
  retry: (id: string) => request<Job>('/jobs/' + id + '/retry', { method: 'POST' }),
  resume: (id: string) => request<Job>('/jobs/' + id + '/resume', { method: 'POST' }),
  prepareVideo: (id: string, settings: { profile: 'erase' }, signal?: AbortSignal) => request<Asset>('/assets/' + id + '/prepare-video', { method: 'POST', ...json(settings), signal }),
  inspectVideoAsset: (id: string, signal?: AbortSignal) => request<Asset>('/assets/' + id + '/inspect-video', { method: 'POST', signal }),
  async upload(file: File, kind: AssetKind, metadata: Partial<Asset> = {}) {
    const body = new FormData(); body.append('file', file); body.append('kind', kind);
    body.append('metadata', JSON.stringify(metadata));
    return request<Asset>('/assets', { method: 'POST', body });
  },
};
