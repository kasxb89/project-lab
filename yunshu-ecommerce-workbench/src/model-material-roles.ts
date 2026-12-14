import type { MaterialRole, ModelDescriptor } from '../shared/types';
import { modelMaterialRequirements, type ModelParameterSettingsValue } from '../shared/model-parameter-settings.mjs';

const labels: Partial<Record<MaterialRole,string>> = {product:'商品',person:'人物',background:'背景',reference:'参考','character-reference':'角色参考','style-reference':'风格参考'};

/** Task-local purposes keep reference URLs under the server upload boundary. */
export function imageMaterialRoleOptions(model?: ModelDescriptor, settings: ModelParameterSettingsValue = {}, current?: string) {
  const available = new Set<string>(['product','person','background','reference']);
  if (model) for (const field of modelMaterialRequirements(model,settings)) if (field.assetRole) available.add(field.assetRole);
  return Object.entries(labels).filter(([value])=>available.has(value)||value===current).map(([value,label])=>({value:value as MaterialRole,label:label!+(available.has(value)?'':' · 当前配置不可用'),disabled:!available.has(value)}));
}
