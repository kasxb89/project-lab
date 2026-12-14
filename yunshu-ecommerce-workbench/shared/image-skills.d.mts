export type ImageMaterialRole = 'product' | 'person' | 'background' | 'reference';
export interface ImageSkill { id:string; name:string; category:string; description:string; defaultPrompt:string; canvasOnly:boolean; requirements:{role:ImageMaterialRole;label:string;min:number;max:number}[]; needsInstruction?:boolean; instructionLabel?:string; replacementRequired?:boolean; }
export interface ImageSkillAsset { id:string; name:string; kind?:string; alias?:string; }
export const IMAGE_SKILLS:readonly ImageSkill[];
export function getImageSkill(value:string):ImageSkill | undefined;
export function imageAssetRole(asset:ImageSkillAsset,roles?:Record<string,string>):string;
export function imageSkillErrors(value:string,assets?:ImageSkillAsset[],roles?:Record<string,string>,prompt?:string):string[];
export function buildImageSkillPrompt(value:string,prompt?:string,assets?:ImageSkillAsset[],roles?:Record<string,string>):string;
