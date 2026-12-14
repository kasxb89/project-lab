import type { Asset, MaterialRole } from '../shared/types';
import type { WorkspaceRecord } from './workspace-api';
type Purpose=MaterialRole;
export function mergeCreationPickerSelection(input:{selected:string[];assetRoles:Record<string,Purpose>;roleIds:string[];chosen:Asset[];chosenRoleIds?:string[];assets:Asset[];roles:WorkspaceRecord[];purpose:Purpose;accept?:'image'|'video'|'audio';maxMaterials:number;limits:{maxImages:number;maxVideos:number;maxAudio:number};director?:boolean;replaceId?:string|null}):{selected:string[];assetRoles:Record<string,Purpose>;roleIds:string[]};
