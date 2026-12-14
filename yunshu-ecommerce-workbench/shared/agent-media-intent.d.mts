import type { Asset } from './types';
export const AGENT_MEDIA_ANALYSIS_PROMPT:string;
export function validAgentAnalysisAsset(asset?:Partial<Asset>|null):boolean;
export function resolveAgentMediaIntent(prompt?:unknown,assets?:Array<Partial<Asset>|null|undefined>):{prompt:string;mediaOnlyAnalysis:boolean};
