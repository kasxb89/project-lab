import type { Asset } from './business';
import type { RoleRecord } from './roles';
const uuid=/^[a-f0-9-]{36}$/;
function images(role:RoleRecord|undefined,assets:Asset[]):string[]{
  const ids=role?.data.imageIds;if(!role||role.archived||role.data.authorized!==true||!Array.isArray(ids)||ids.length>6||!ids[0]||ids.some(id=>id!==null&&id!==''&&(typeof id!=='string'||!uuid.test(id))))throw new Error('角色不可用或未授权，请核对角色档案');
  const refs=ids.filter((id):id is string=>!!id);if(refs.some(id=>!assets.some(asset=>asset.id===id&&!asset.archived&&asset.mime.startsWith('image/')))||role.data.audioId&&!assets.some(asset=>asset.id===role.data.audioId&&!asset.archived&&asset.mime.startsWith('audio/')))throw new Error('角色图片或录音已失效，请先更新档案');return refs;
}
export function validateRoleBindings(roleIds:string[],assetIds:string[],assetRoles:Record<string,string>,roles:RoleRecord[],assets:Asset[]):void{
  if(!Array.isArray(roleIds)||roleIds.length>10||new Set(roleIds).size!==roleIds.length||roleIds.some(id=>!uuid.test(id)))throw new Error('最多引用10个不同的有效角色');
  for(const id of roleIds){const refs=images(roles.find(role=>role.id===id),assets);if(refs.some(assetId=>!assetIds.includes(assetId)||assetRoles[assetId]!=='person'))throw new Error('角色图片引用已不完整，请重新选择角色或解除身份引用');}
}
export function addRoleBinding<T extends {assetIds:string[];assetRoles:Record<string,string>;roleIds?:string[]}>(draft:T,roleId:string,roles:RoleRecord[],assets:Asset[],maximum:number):T{
  const refs=images(roles.find(role=>role.id===roleId),assets),assetIds=[...new Set([...draft.assetIds,...refs])],roleIds=[...new Set([...(draft.roleIds||[]),roleId])];if(assetIds.length>maximum||roleIds.length>10)throw new Error('带入完整角色图片后超出当前素材或10角色上限');return {...draft,assetIds,roleIds,assetRoles:{...draft.assetRoles,...Object.fromEntries(refs.map(id=>[id,'person']))}};
}
/** Removing an image deliberately detaches only identities whose references became incomplete. */
export function retainedRoleBindings(roleIds:string[],assetIds:string[],roles:RoleRecord[]):string[]{return roleIds.filter(id=>{const refs=roles.find(role=>role.id===id)?.data.imageIds?.filter(Boolean);return !!refs?.length&&refs.every(assetId=>assetIds.includes(assetId!));});}
