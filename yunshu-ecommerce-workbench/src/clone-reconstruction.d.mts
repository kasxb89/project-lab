export function cloneReconstructionModel(model: {protocol?:string}|undefined): boolean;
export function characterReplacementModel(model: {protocol?:string;capabilities?:{characterReplacement?:{maxImages:number;maxVideos:number}}}|undefined): boolean;
export function characterReplacementIssue(model: import('../shared/types').ModelDescriptor|undefined, assets: import('../shared/types').Asset[], assetRoles?:Record<string,string>): string|undefined;
export function characterReplacementRequest(draft: Record<string,any>, assets: import('../shared/types').Asset[]): Record<string,any>;
export function cloneReconstructionConfirmed(draft: Record<string,any>): boolean;
export function cloneReconstructionRequest(draft: Record<string,any>): Record<string,any>;
export function cloneReconstructionApplication(task: Record<string,any>): {selected:string[];prompt:string;cloneReferenceId:string;cloneFrameIds:string[];assetRoles:Record<string,any>}|undefined;
export function restoreCloneAnalysisInputs<T extends Record<string,any>>(draft:T):T;
