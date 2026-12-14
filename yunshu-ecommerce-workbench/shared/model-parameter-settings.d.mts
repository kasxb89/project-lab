import type { ModelDescriptor, ModelParameterField, ModelParameterValue } from './types';
export interface ModelParameterSettingsValue {
  modelId?: string; ratio?: string; resolution?: string; imageResolution?: string;
  duration?: number; targetDuration?: number; audio?: boolean; format?: string; quality?: string; count?: number; mode?: string;
  providerParams?: Record<string, ModelParameterValue>;
  native?: { durationMode?: 'fixed' | 'auto'; taskType?: string; draft?: boolean; draftSourceTaskId?: string };
}
export interface PresentedModelParameter {
  key: string; label: string; type: string; required: boolean; description: string;
  value?: ModelParameterValue; options: { value: string | number | boolean; label: string; description: string }[];
  min?: number; max?: number; step: number | 'any'; disabled: boolean; invalid: boolean;
}
export interface ModelMaterialRequirement {
  key: string; mediaType: 'image' | 'video' | 'audio'; label: string; max: number; min: number; formats: string[];
  maxBytes?: number; nativeMaxBytes?: number; transportMaxBytes?: number; maxDuration?: number; minDuration?: number; description: string;
  assetRole?: 'character-reference' | 'style-reference';
}
export function modelParameterSchema(model?: ModelDescriptor): Record<string, ModelParameterField>;
export function modelParameterAvailable(condition: Record<string, ModelParameterValue> | undefined, values: Record<string, ModelParameterValue>): boolean;
export function modelParameterFields(model?: ModelDescriptor, settings?: ModelParameterSettingsValue): PresentedModelParameter[];
export function normalizeModelParameterSettings<T extends ModelParameterSettingsValue>(settings: T, model: ModelDescriptor): T;
export function synchronizeModelParameterSettings<T extends ModelParameterSettingsValue>(settings: T, model: ModelDescriptor): T;
export function updateModelParameter<T extends ModelParameterSettingsValue>(settings: T, model: ModelDescriptor, key: string, value: ModelParameterValue | undefined): T;
export function modelParameterErrors(model: ModelDescriptor | undefined, settings: ModelParameterSettingsValue): string[];
export function modelPromptOptional(model:ModelDescriptor|undefined,settings?:ModelParameterSettingsValue):boolean;
export function modelMaterialRequirements(model?: ModelDescriptor, settings?: ModelParameterSettingsValue): ModelMaterialRequirement[];
export function modelMaterialLimits(model?: ModelDescriptor, settings?: ModelParameterSettingsValue,options?:{directorPlan?:Record<string,unknown>}): Pick<import('./types').ModelCapabilities, 'maxImages'|'maxVideos'|'maxAudio'>;
