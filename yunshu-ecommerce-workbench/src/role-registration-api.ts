import { workspaceRequest, WorkspaceRequestError } from './workspace-api';
import type { CreativeQuote } from './account-api';

export interface RoleRegistrationConfig {
  configured:boolean;provider:string;protocol:string;billingEnabled:boolean;
  mode?:'hosted-reference';nativeTraining?:boolean;
  capabilities:{maxImages:number;creationMethods:string[];audioOptional:boolean;nativeTraining?:boolean;referenceMedia?:string[];generationProtocols?:string[]};
  referencePricing?:{credits:number;originalCredits:number;referenceOnly:true};
}
export interface RoleRegistrationView {
  id:string;roleId:string;clientRequestId:string;
  status:'registering'|'processing'|'ready'|'failed'|'submission_unknown';
  waiting:boolean;canResume:boolean;provider:string;createdAt:string;updatedAt:string;
  generationBinding?:'images-only'|'native-reference'|'hosted-reference';supportedProtocols?:string[];mode?:'hosted-reference';nativeTraining?:boolean;imageCount?:number;manifestSha256?:string;
  error?:string;billing?:Record<string,unknown>;
}
const path=(id:string)=>'/api/roles/'+encodeURIComponent(id)+'/registration';
const post=(body:unknown)=>({method:'POST',body:JSON.stringify(body)});
export const roleRegistrationApi={
  config:()=>workspaceRequest<RoleRegistrationConfig>('/api/role-registration/config'),
  current:async(id:string)=>{try{return await workspaceRequest<RoleRegistrationView>(path(id));}catch(error){if(error instanceof WorkspaceRequestError&&error.status===404)return null;throw error;}},
  list:()=>workspaceRequest<RoleRegistrationView[]>('/api/role-registrations'),
  quote:(id:string)=>workspaceRequest<CreativeQuote>(path(id)+'/quote',post({})),
  create:(id:string,clientRequestId:string,quoteFingerprint:string)=>workspaceRequest<RoleRegistrationView>(path(id),post({clientRequestId,quoteFingerprint})),
  rebind:(id:string)=>workspaceRequest<RoleRegistrationView>(path(id),post({clientRequestId:crypto.randomUUID(),rebind:true})),
  cancel:(id:string)=>workspaceRequest<RoleRegistrationView>(path(id)+'/cancel',post({})),
  resume:(id:string)=>workspaceRequest<RoleRegistrationView>(path(id)+'/resume',post({})),
};
