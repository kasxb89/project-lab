import type { Asset, ModelCapabilities, ModelDescriptor } from '../shared/types';
import type { ModelParameterSettingsValue } from '../shared/model-parameter-settings.mjs';
export function videoMaterialGroups(materials: Asset[], assetRoles: Record<string,string>,separateVideo?:boolean): Record<'product'|'person'|'reference'|'audio',Asset[]>;
export function videoMaterialSlots(materials:Asset[],assetRoles:Record<string,string>,limits?:Pick<ModelCapabilities,'maxImages'|'maxVideos'|'maxAudio'>,options?:{model?:ModelDescriptor;settings?:ModelParameterSettingsValue;directorPlan?:Record<string,unknown>}):{purpose:'product'|'person'|'reference'|'audio';label:string;image:number;type:'image'|'video'|'audio';limit:number;min:number;count:number;atCapacity:boolean;description:string;requirementKey?:string}[];
export function swapVideoFrameOrder(materials:Asset[]):string[];
