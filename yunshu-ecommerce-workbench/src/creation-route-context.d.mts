export function creationRouteKey(path:string):string;
export function creationRouteSkill(path:string,image?:boolean):string;
export function creationNavigationSkill(value:string,image?:boolean):import('../shared/workspace-navigation.mjs').NavigationSkill|undefined;
export function creationSkillPath(path:string,value:string,image?:boolean):string;
export function applyCreationSkill<T extends {skill:string;settings:{duration:number;targetDuration?:number}}>(draft:T,value:string|undefined,image?:boolean):T;
