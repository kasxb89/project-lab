import type {Asset} from '../shared/types';
import type {AgentPreviewSession} from './agent-preview-state.mjs';
import type {CreativeTask} from './workspace-api';
import type {CreativePricing} from './account-api';
export interface AgentPendingToolApproval {stepId:string;title:string;tool:'image'|'video'|'quality'|'erase';modelId:string;modelName:string;settings:Record<string,unknown>;sourceKind?:'image'|'video';count:number;referenceCount:number;quote:{quotedAt?:string;enabled:boolean;chargeable:boolean;credits:number;availableCredits:number;sufficientBalance:boolean;components:unknown[];reason?:string;pricing?:CreativePricing;requiresConfirmation?:boolean};quoteFingerprint:string;costNote:string}
export interface AgentToolDecisionBody {runId:string;stage?:'tool';stepId:string;quoteFingerprint:string}
export function rejectedAgentTool(run:unknown):boolean;
export function completedAgentMedia(session:AgentPreviewSession|null,assets?:Asset[],editTasks?:CreativeTask[]):Asset[];
export function agentToolDecisionBody(runId:string,pending:AgentPendingToolApproval,decision:'approve'|'reject'):AgentToolDecisionBody;
export function agentToolSummary(pending:AgentPendingToolApproval):string;
export function agentToolCost(pending:AgentPendingToolApproval):string;
