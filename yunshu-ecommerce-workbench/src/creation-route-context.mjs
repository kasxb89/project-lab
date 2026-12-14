import {getImageSkill} from '../shared/image-skills.mjs';
import {navigationSkill} from '../shared/workspace-navigation.mjs';

const presentationQueries=['skill','skill_pack','skill_panel','skill_category','category'];
/** A skill changes the current draft's direction, not its project identity. */
export function creationRouteKey(path){
 const [address,hash]=path.split('#'),[pathname,search]=address.split('?');
 if(!/^\/toolbox\/(?:video|image)-generation$/.test(pathname))return path;
 const query=new URLSearchParams(search);for(const name of presentationQueries)query.delete(name);query.sort();
 return pathname+(query.size?'?'+query.toString():'')+(hash?'#'+hash:'');
}
export function creationRouteSkill(path,image=false){
 const query=new URLSearchParams(path.split('?')[1]?.split('#')[0]),value=query.get('skill')||query.get('skill_pack')||'';
 return (image?getImageSkill(value):navigationSkill(value,'video'))?.name||'';
}
export function creationNavigationSkill(value,image=false){
 return navigationSkill(image?getImageSkill(value)?.name:value,image?'image':'video');
}
/** Keep the current project and unrelated query state when changing direction. */
export function creationSkillPath(path,value,image=false){
 const [address,hash]=path.split('#'),[pathname,search]=address.split('?'),query=new URLSearchParams(search),entry=value?creationNavigationSkill(value,image):undefined;
 if(value&&!entry)return path;
 for(const name of ['skill','skill_pack','skill_panel'])query.delete(name);
 if(entry)query.set(image?'skill_pack':'skill',entry.id);
 return pathname+(query.size?'?'+query.toString():'')+(hash?'#'+hash:'');
}
export function applyCreationSkill(draft,value,image=false){
 if(value===undefined||value===draft.skill)return draft;
 const next={...draft,skill:value,directorPlan:undefined,directorTaskId:undefined};
 if(value&&!image)Object.assign(next,{director:true,settings:{...draft.settings,duration:draft.settings.targetDuration??draft.settings.duration,targetDuration:undefined,native:undefined}});
 return next;
}
