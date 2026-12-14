import type {ModelDescriptor} from './types';
export const AGENT_GENERATION_SETTING_FIELDS:readonly string[];
export function normalizeAgentNativeSettings<T>(settings:T,model?:ModelDescriptor):T;
