import {createHash} from 'node:crypto';
import {navigationSkill} from '../shared/workspace-navigation.mjs';

const VERSION='2026-10-28.1';
const guidance=Object.freeze({
  'ecommerce-spoken-selling':'让推荐者围绕一个明确需求展示商品的使用动作，以可观察的细节建立信任。',
  'ecommerce-promotion-conversion':'先展示商品与使用价值，再呈现用户已确认的优惠及行动邀请；没有确认的优惠不补写。',
  'ecommerce-scene-seeding':'从一个具体使用场景进入，让商品参与解决当下需求，以使用后的动作收尾。',
  'ecommerce-pain-point-solution':'用可见事件表现一个具体痛点，再展示商品怎样被使用解决它；不虚构功效或对比数据。',
  'ecommerce-function-demo':'清楚展示一次可理解的操作、对应功能及可观察的结果，不只拍静物外观。',
  'local-store-discovery':'沿门头、进入门店、发现特色的空间动线呈现到店理由，保留真实门头与环境。',
  'local-store-visit-record':'按实际到店顺序表现进入、体验与离店动作，不把创作人物冒充真实顾客证言。',
  'local-store-signature-experience':'围绕一个已确认的招牌项目展示准备、体验及具体细节，避免堆叠无关项目。',
  'local-store-group-buy-conversion':'先展示真实门店与可观察的体验价值，再使用用户确认的团购内容和到店邀请。',
  'advertising-brand-proposition':'用一个与品牌理念有关的具体人物选择或动作表现价值主张，保持一致视觉风格。',
  'advertising-brand-story':'用人物目标、关键行动和结果讲述品牌相关的小故事；品牌历史仅采用用户确认事实。',
  'advertising-lifestyle':'塑造一个具体生活片段，让品牌或商品自然参与人物动作，形成可理解的生活向往。',
  'advertising-creative-concept':'围绕一个清晰视觉概念安排有因果的动作与收尾记忆点，保持参考主体身份。',
  'short-drama-dialogue':'先明确人物各自目标，让人物交流与可见反应推动冲突；不新增或改写用户确认的台词。',
  'short-drama-reversal':'先给出可回看的动作铺垫，再通过新信息或人物选择产生反转，结尾回应开头。',
  'short-drama-suspense':'先呈现一个具体异常或未解问题，通过人物追踪和反应逐步揭示信息，不只堆阴暗氛围。',
  'short-drama-emotional':'用具体关系、可见事件和人物反应承载情绪变化，让情绪具有动作上的起因与落点。',
  'short-drama-product-placement':'让商品在人物目标或关键动作中发挥自然作用，保持商品身份，不强塞无关广告口播。',
});
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

// This is a short media-generation direction, not the director runtime skill.
// Freeze it when a new video job is validated so later recovery uses the same
// approved text even if the catalog's future display copy changes.
export function createVideoCreativeDirection({skill='',directorPlan,settings={}}={}){
  const selected=!directorPlan&&navigationSkill(skill,'video');
  const prompt=selected?[
    `创作方向：${selected.category} / ${selected.name}。目标：${selected.description}。`,
    '执行重点：'+guidance[selected.id],
    '保持用户明确要求、真实参考主体、确认台词和本请求的时长及参数；不补造未经确认的价格、优惠、功效或门店信息。',
    ...(settings.audio===false?['本次成片静音，只用可见动作与镜头表现方向，不添加口播、对白、配乐或音效。']:[]),
  ].join('\n'):'';
  const snapshot={version:VERSION,id:selected?.id||null,prompt};
  return {...snapshot,hash:digest(snapshot)};
}

export function videoCreativeDirectionPrompt(task,{legacyH3=false}={}){
  if(task.tool!=='video')return '';
  const snapshot=task.videoCreativeDirection;
  if(snapshot===undefined){
    // Existing persisted jobs were approved under the old protocol behavior.
    return legacyH3&&task.skill?`创作方向：${task.skill}`:'';
  }
  const value={version:snapshot?.version,id:snapshot?.id,prompt:snapshot?.prompt};
  if(!snapshot||typeof value.version!=='string'||!(value.id===null||typeof value.id==='string')||typeof value.prompt!=='string'||value.prompt.length>3000||snapshot.hash!==digest(value)){
    throw Object.assign(new Error('视频创作方向记录无效，请重新核对任务；未追加新的生成请求'),{code:'INVALID_VIDEO_DIRECTION_SNAPSHOT',status:409});
  }
  // A confirmed structured plan always wins over a new direction selection.
  return task.directorPlan?'':value.prompt;
}

export function ordinaryVideoPrompt(task){
  return [task.prompt,videoCreativeDirectionPrompt(task)].filter(Boolean).join('\n');
}
