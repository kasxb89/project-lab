import type { Asset } from '../shared/types';
import type { WorkspaceRecord } from './workspace-api';
export interface AgentComposerDraft {version:1;prompt:string;assetIds:string[];roleAssetIds:Record<string,string[]>;}
export function agentComposerDraft(value?:{prompt?:unknown;assetIds?:unknown;roleAssetIds?:unknown}):AgentComposerDraft;
export function readAgentComposerDraft(raw:string|null):AgentComposerDraft;
export function validateAgentComposerDraft(value:AgentComposerDraft,assets:Asset[],roles:WorkspaceRecord[]):{draft:AgentComposerDraft;removedAssets:number;removedRoles:number};
