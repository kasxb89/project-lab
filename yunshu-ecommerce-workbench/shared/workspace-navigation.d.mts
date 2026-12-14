export interface NavigationSkill { readonly id:string; readonly category:string; readonly name:string; readonly description:string; readonly route:string; }
export const VIDEO_NAVIGATION: readonly NavigationSkill[];
export const IMAGE_NAVIGATION: readonly NavigationSkill[];
export function navigationSkill(value:string,type?:'image'|'video'):NavigationSkill|undefined;
