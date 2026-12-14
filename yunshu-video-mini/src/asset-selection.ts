export interface Asset {
  id: string;
  name: string;
  kind: string;
  mime: string;
  archived?: boolean;
  alias?: string;
}

export type MaterialRole = 'product' | 'person' | 'background' | 'reference' | 'audio';
export interface AssetSelection { assetIds: string[]; assetRoles: Record<string, MaterialRole>; }
interface SelectionStorage { getStorageSync(key: string): unknown; setStorageSync(key: string, value: unknown): void; removeStorageSync(key: string): void; }
export type AssetCategory = 'image' | 'video' | 'audio' | 'other';
export interface NativeMediaFile { tempFilePath: string; size: number; fileType?: string; duration?: number; width?: number; height?: number; }
const ROLES: MaterialRole[] = ['product', 'person', 'background', 'reference', 'audio'];
const emptySelection = (): AssetSelection => ({ assetIds: [], assetRoles: {} });
function key(ownerId: string): string {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(ownerId) || ownerId === 'anonymous') throw new Error('请先登录后选择素材');
  return 'sample.mp.asset-selection.v1:' + 'offline' + ':' + ownerId;
}
function selection(value: unknown): AssetSelection {
  if (!value || typeof value !== 'object') return emptySelection();
  const input = value as Partial<AssetSelection>;
  const assetIds = Array.isArray(input.assetIds) ? [...new Set(input.assetIds.filter((id): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(id)))].slice(0, 100) : [];
  const roles = input.assetRoles && typeof input.assetRoles === 'object' && !Array.isArray(input.assetRoles) ? input.assetRoles : {};
  const assetRoles: Record<string, MaterialRole> = {};
  for (const id of assetIds) if (ROLES.includes(roles[id])) assetRoles[id] = roles[id];
  return { assetIds, assetRoles };
}
// Keep the last confirmed selection. The create page writes its current draft
// before opening the picker; cancelling the picker leaves that draft intact.
export function readAssetSelection(storage: SelectionStorage, ownerId: string): AssetSelection {
  const storageKey = key(ownerId);
  try { return selection(storage.getStorageSync(storageKey)); } catch { return emptySelection(); }
}
export function writeAssetSelection(storage: SelectionStorage, ownerId: string, value: { assetIds: string[]; assetRoles: Record<string, string> }): void {
  storage.setStorageSync(key(ownerId), selection(value));
}
export function clearAssetSelection(storage: SelectionStorage, ownerId: string): void { storage.removeStorageSync(key(ownerId)); }
export function assetCategory(asset: Pick<Asset, 'mime'>): AssetCategory {
  return asset.mime.startsWith('image/') ? 'image' : asset.mime.startsWith('video/') ? 'video' : asset.mime.startsWith('audio/') ? 'audio' : 'other';
}
export function defaultMaterialRole(asset: Pick<Asset, 'mime' | 'kind'>): MaterialRole {
  const category = assetCategory(asset);
  if (category === 'audio') return 'audio';
  if (category === 'video') return 'reference';
  // Ordinary image uploads remain neutral. Preserve explicit kinds on older
  // assets; selecting a use changes assetRoles, never the stored asset kind.
  return ['product', 'person', 'background'].includes(asset.kind) ? asset.kind as MaterialRole : 'reference';
}
export function filterAssets(assets: Asset[], category = 'all', search = ''): Asset[] {
  const query = search.trim().toLowerCase();
  return assets.filter(asset => !asset.archived && (category === 'all' || assetCategory(asset) === category) && (!query || (asset.name + ' ' + (asset.alias || '')).toLowerCase().includes(query)));
}
export function formatAssetSize(size: number): string {
  if (!Number.isFinite(size) || size < 0) return '大小未知';
  return size < 1024 * 1024 ? (size / 1024).toFixed(size < 1024 ? 1 : 0) + ' KB' : (size / 1024 / 1024).toFixed(1) + ' MB';
}
export function validateNativeUpload(file: NativeMediaFile, category: 'image' | 'video'): void {
  if (!file.tempFilePath || !Number.isFinite(file.size) || file.size <= 0) throw new Error('请选择非空文件');
  if (file.fileType && file.fileType !== category) throw new Error('所选文件类型不符，请重新选择');
  const maximum = category === 'video' ? 100 : 20;
  if (file.size > maximum * 1024 * 1024) throw new Error((category === 'video' ? '视频' : '图片') + '不能超过 ' + maximum + ' MB');
}
