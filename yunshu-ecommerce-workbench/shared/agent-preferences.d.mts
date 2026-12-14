import type { ModelDescriptor } from './types';
export interface AgentPreferences {
  image?: { modelIds?: string[]; ratio?: string; imageResolution?: string; quality?: string; format?: string; count?:number; providerParams?:Record<string,import('./types').ModelParameterValue> };
  video?: { modelIds?: string[]; ratio?: string; resolution?: string; duration?: number; targetDuration?:number; audio?:boolean; count?:number; providerParams?:Record<string,import('./types').ModelParameterValue> };
}
export function validateAgentPreferences(value?: unknown): AgentPreferences;
export function applyAgentPreferencesToPlan<T>(plan: T, preferences: unknown, models: ModelDescriptor[] | { images: ModelDescriptor[]; videos: ModelDescriptor[] }): T;
