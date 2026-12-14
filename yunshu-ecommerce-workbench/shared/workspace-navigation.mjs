import { IMAGE_SKILLS } from './image-skills.mjs';

export const VIDEO_NAVIGATION = Object.freeze([
  ['ecommerce-spoken-selling','电商带货','口播带货','真人推荐，建立购买信任'],
  ['ecommerce-promotion-conversion','电商带货','促销转化','放大优惠，推动立即下单'],
  ['ecommerce-scene-seeding','电商带货','场景种草','植入场景，激发使用需求'],
  ['ecommerce-pain-point-solution','电商带货','痛点解决','直击痛点，展示解决效果'],
  ['ecommerce-function-demo','电商带货','功能演示','演示功能，证明产品价值'],
  ['local-store-discovery','同城到店','门店发现','突出特色，制造到店理由'],
  ['local-store-visit-record','同城到店','到店实录','真实体验，建立消费信任'],
  ['local-store-signature-experience','同城到店','招牌体验','聚焦招牌，证明门店价值'],
  ['local-store-group-buy-conversion','同城到店','同城团购','突出优惠，推动到店核销'],
  ['advertising-brand-proposition','品牌广告','品牌主张','传递理念，建立价值认同'],
  ['advertising-brand-story','品牌广告','品牌故事','讲述故事，强化品牌信任'],
  ['advertising-lifestyle','品牌广告','生活方式','塑造场景，建立品牌向往'],
  ['advertising-creative-concept','品牌广告','创意概念','创意表达，强化品牌记忆'],
  ['short-drama-dialogue','剧情短片','对话短剧','人物冲突，推动剧情发展'],
  ['short-drama-reversal','剧情短片','反转短剧','剧情反转，制造传播记忆'],
  ['short-drama-suspense','剧情短片','悬念短剧','设置悬念，持续吸引观看'],
  ['short-drama-emotional','剧情短片','情绪短片','情绪共鸣，强化内容感染'],
  ['short-drama-product-placement','剧情短片','产品植入','融入剧情，自然传递价值'],
].map(([id,category,name,description])=>Object.freeze({id,category,name,description,route:'/toolbox/video-generation?skill='+id})));

const IMAGE_ROUTES = {
  'face-three-view':'character-face-turnaround', 'person-four-view':'character-fullbody-sheet',
  'model-face-swap':'change-face', 'face-fusion':'dual-face-fusion',
  'garment-on-person':'change-cloth', 'product-in-use':'model-product-try-on',
  'product-white-background':'product-white-background', 'garment-redesign':'element-replace',
  'person-in-scene':'background-change', 'photoreal-person':'portrait-realism-enhance', 'image-refine':'product-refine',
};
export const IMAGE_NAVIGATION = Object.freeze(IMAGE_SKILLS.filter(item=>!item.canvasOnly).map(item=>Object.freeze({
  id:IMAGE_ROUTES[item.id]||item.id, category:item.category, name:item.name, description:item.description,
  route:'/toolbox/image-generation?skill_pack='+ (IMAGE_ROUTES[item.id]||item.id),
})));

export function navigationSkill(value, type='video') {
  return (type==='image'?IMAGE_NAVIGATION:VIDEO_NAVIGATION).find(item=>item.id===value||item.name===value);
}
