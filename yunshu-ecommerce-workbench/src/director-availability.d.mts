import type { Asset, ModelCatalog, ModelDescriptor, ProviderInfo } from '../shared/types';
export function connectedCreativeModel(model: ModelDescriptor | undefined): model is ModelDescriptor;
export function planningCapability(catalog: ModelCatalog, provider: ProviderInfo | undefined, materials?: Pick<Asset, 'mime'>[]): {textModel?: ModelDescriptor; issue: string};
export function directorDurationChoices(model: ModelDescriptor | undefined): number[];
export function directorPlanningDurationIssue(model: ModelDescriptor | undefined, duration: number): string;
export function creationLanguageLabel(value: string): string;
