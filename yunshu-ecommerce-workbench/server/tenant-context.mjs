import { AsyncLocalStorage } from 'node:async_hooks';
import { HttpError } from './validation.mjs';

export const LOCAL_OWNER = 'local';
const context = new AsyncLocalStorage();
export const normalizeClientSource = value => value === 'web' || value === 'miniapp' ? value : 'unknown';
export const currentOwner = () => context.getStore()?.ownerId || LOCAL_OWNER;
export const currentClientSource = () => normalizeClientSource(context.getStore()?.clientSource);

// Only server-authenticated sessions or persisted server-owned billing records
// supply this context. A request body, transport or header is never a source.
export const captureContext = () => Object.freeze({ ownerId: currentOwner(), clientSource: currentClientSource() });
export const withContext = (value, work) => context.run(Object.freeze({ ownerId: value?.ownerId || LOCAL_OWNER, clientSource: normalizeClientSource(value?.clientSource) }), work);
export const withClientSource = (clientSource, work) => withContext({ ownerId: currentOwner(), clientSource }, work);
export const withOwner = (ownerId, work) => withContext({ ownerId, clientSource: ownerId === currentOwner() ? currentClientSource() : 'unknown' }, work);

// Asynchronous provider callbacks retain the verified request identity.
export class OwnedMap {
  constructor(map) { this.map = map; }
  get(id) { const value = this.map.get(id); return value?.ownerId === currentOwner() ? value : undefined; }
  has(id) { return this.get(id) !== undefined; }
  set(id, value) {
    const ownerId = currentOwner(), previous = this.map.get(id);
    if (previous && previous.ownerId !== ownerId || value.ownerId && value.ownerId !== ownerId) throw new HttpError(404, '资源不存在', 'NOT_FOUND');
    value.ownerId = ownerId; this.map.set(id, value); return this;
  }
  delete(id) { return this.has(id) ? this.map.delete(id) : false; }
  *values() { for (const value of this.map.values()) if (value.ownerId === currentOwner()) yield value; }
  *entries() { for (const value of this.values()) yield [value.id, value]; }
  *keys() { for (const value of this.values()) yield value.id; }
  [Symbol.iterator]() { return this.entries(); }
  get size() { return [...this.values()].length; }
}

const OUTPUT_URL_KEYS = new Set(['url','imageUrl','videoUrl','audioUrl','outputUrl','frameUrl']);
export function referencesUrl(value, url, key) {
  // Descriptions/prompts are editable input, never evidence of output ownership.
  if (typeof value === 'string') return OUTPUT_URL_KEYS.has(key) && value.split('?')[0] === url;
  if (Array.isArray(value)) return value.some(item => referencesUrl(item, url, key));
  if (value && typeof value === 'object') return Object.entries(value).some(([name,item]) => referencesUrl(item, url,name));
  return false;
}

export function validateRecordReferences(value, store) {
  const assetKeys = new Set(['assetId','referenceId','frameId','audioId','sourceVideoId','avatarId']);
  const assetLists = new Set(['assetIds','imageIds','frameIds','referenceIds']);
  const recordKeys = new Set(['libraryId','roleId']);
  function walk(item, key) {
    if (typeof item === 'string' && item) {
      if (assetKeys.has(key) && !store.assets.has(item)) throw new HttpError(400, '引用的素材不存在', 'INVALID_ASSET_REFERENCE');
      if (recordKeys.has(key) && !store.records.has(item)) throw new HttpError(400, '引用的角色或资产库不存在', 'INVALID_RECORD_REFERENCE');
      const localFile = /^\/api\/assets\/([a-f0-9-]{36})\/(file|download)(?:\?|$)/.exec(item);
      if (localFile && !store.assets.has(localFile[1])) throw new HttpError(400, '引用的素材不存在', 'INVALID_ASSET_REFERENCE');
    } else if (Array.isArray(item)) {
      if (assetLists.has(key) && item.some(id => !(key==='imageIds'&&(id===''||id===null)) && (typeof id !== 'string' || !store.assets.has(id)))) throw new HttpError(400, '引用的素材不存在', 'INVALID_ASSET_REFERENCE');
      if (key === 'roleIds' && item.some(id => !store.records.has(id))) throw new HttpError(400, '引用的角色不存在', 'INVALID_RECORD_REFERENCE');
      item.forEach(child => walk(child, key));
    } else if (item && typeof item === 'object') Object.entries(item).forEach(([name, child]) => walk(child, name));
  }
  walk(value);
}
