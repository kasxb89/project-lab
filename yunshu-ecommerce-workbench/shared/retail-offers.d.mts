import type { ModelDescriptor } from './types';
import type { ModelParameterSettingsValue, PresentedModelParameter } from './model-parameter-settings.mjs';
export function retailOffer(model:ModelDescriptor,settings?:ModelParameterSettingsValue):NonNullable<ModelDescriptor['retailOffers']>[number]|undefined;
export function retailSettings<T extends ModelParameterSettingsValue>(settings:T,model:ModelDescriptor,options?:{strict?:boolean;assets?:unknown[]}):T;
export function retailRequestParams(model:ModelDescriptor,settings:ModelParameterSettingsValue,prompt?:string):Record<string,unknown>;
export function retailParameterDetails(model:ModelDescriptor,settings:ModelParameterSettingsValue):PresentedModelParameter[];
