export type AssetKind = 'image' | 'reference' | 'product' | 'person' | 'background' | 'audio' | 'frame';
export interface Asset {
  id: string; kind: AssetKind; name: string; url: string; mime: string; size: number; createdAt: string;
  width?: number; height?: number; duration?: number; timestamp?: number; alias?: string;
  fps?:number;
  processing?:{tool?:string;profile?:string;sourceAssetIds?:string[];sourceMetadata?:{width?:number;height?:number;duration?:number};[key:string]:unknown};
  source?: 'upload' | 'generated'; archived?: boolean; libraryId?: string | null;
  tool?: string; taskId?: string; outputRole?: 'final' | 'segment'; segmentIndex?: number;
  start?: number; end?: number;
  module?: string; moduleIndex?: number; itemIndex?: number;
}
export interface ModelCapabilities {
  ratios: string[]; resolutions: string[]; durations: number[];
  maxImages: number; maxVideos: number; maxAudio: number;
  maxGenerationDuration?: number; maxReferenceDuration?: number; audioOnly?: boolean;
  generationDurationLimits?: Record<string, { min: number; max: number }>;
  qualities?:string[];outputFormats?:string[];audioControl?:boolean;promptOptional?:boolean;
  outputCount?:{min:number;max:number;default?:number};staged?:{maxTargetDuration:number;maxSegments:number;minSegmentDuration:number;maxSegmentDuration:number;orderedComposition?:boolean};
  advanced?: {
    automaticDuration: boolean; taskTypes: string[]; draft: boolean;
    draftResolution?: string; draftFinalResolution?: string; outputFormats: string[];
    seed?: {min:number;max:number}; promptExtend: boolean; returnLastFrame: boolean;
    watermark: boolean; webSearch: boolean; priority?: {min:number;max:number};
    executionExpiresAfter?: {min:number;max:number};
  };
}
export interface ModelDescriptor {
  id: string; name: string; kind: 'image' | 'video'; provider: string; protocol: string;
  capabilities: ModelCapabilities; capabilitiesSource: 'preview' | 'native' | 'configured';
  configured: boolean; configurationStatus: 'ready' | 'missing-credentials' | 'mapping-required';
  executionMode: 'mock' | 'live' | 'unavailable'; mockReason?: string;
  paramSchema?:Record<string,ModelParameterField>;upstreamModelId?:string;maxPromptChars?:number;frameReferenceExclusive?:boolean;
  paramLinkages?:{control_param:string;control_value:ModelParameterValue;action:string;affected_param:string;affected_values?:ModelParameterValue[];reason?:string}[];
  executionIssues?:{mode:string;message:string}[];
}
export type ModelParameterValue=string|number|boolean|(string|number|boolean)[];
export interface ModelParameterField {
  type:string;label?:string|{zh?:string;en?:string};description?:string;required?:boolean;default?:ModelParameterValue;enum?:(string|number|boolean)[];
  options?:{value:string|number|boolean;label?:string;description?:string;is_default?:boolean;ref_min?:number;ref_max?:number;ref_min_videos?:number;ref_min_audios?:number;prompt_optional?:boolean;available_when?:Record<string,ModelParameterValue>}[];
  available_when?:Record<string,ModelParameterValue>;enum_values_by_quality?:Record<string,(string|number|boolean)[]>;
  min?:number;max?:number;step?:number;max_length?:number;max_items?:number;max_items_by_mode?:Record<string,number>;
  accept_formats?:string[];max_bytes?:number;min_duration_sec?:number;min_duration_sec_by_mode?:Record<string,number>;max_total_duration_sec?:number;
  min_edge_px?:number;max_edge_px?:number;aspect_min?:number;aspect_max?:number;min_pixels?:number;max_pixels?:number;min_fps?:number;max_fps?:number;
  requires_visual_reference?:boolean;always_on?:boolean;combined_duration_budget?:boolean;max_ref_plus_output_sec?:number;
}
export interface ModelCatalog { images: ModelDescriptor[]; videos: ModelDescriptor[]; }
export interface CreativeInput {
  tool: 'image' | 'image-plan' | 'image-set' | 'video' | 'clone' | 'director' | 'prompt' | 'chat' | 'quality' | 'erase' | 'face-privacy' | 'frames' | 'extract-audio' | 'editor' | 'action-reference' | 'voice-convert'; prompt: string; assetIds: string[];
  settings: Record<string, unknown>; skill?: string; assetRoles?: Record<string, string>;roleIds?:string[];
  modules?: {name:string;count:number}[];
  imagePlan?: ImageSetPlan; planConfirmed?: boolean;
  moduleIndex?: number; itemIndex?: number; sourceImageId?: string; editInstruction?: string;
  directorPlan?: DirectorPlan;
  clips?:{id:string;start:number;end?:number;speed:number;volume:number}[];
}
export interface ImageSetPlan {
  productName:string; productDescription:string; sellingPoints:string[]; audience:string;
  visualStyle:string; identityConstraints:string; modules:{name:string;prompt:string}[];
}
export interface DirectorScene {
  id?:string;
  start:number; end:number; duration:number; title:string; description:string;
  dialogue:string; camera:string; prompt:string; assetIds:string[];
  subjectIds?:string[]; supportingAssetIds?:string[]; sound?:string; music?:string; speaker?:string;
  beat?:string; purpose?:string; continuityIn?:string; continuityOut?:string;
}
export interface DirectorPlan {
  title:string; summary:string; scenes:DirectorScene[]; notes:string[]; audioAssetIds?:string[];
  visualStyle?:string; continuity?:string; constraints?:string; audioDirections?:string;
  audience?:string; storyGoal?:string; cta?:string;
  subjects?:{id:string;title:string;description:string;assetIds:string[]}[];
}
export type TaskStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
export interface DirectorReferenceRepair {version:1;fingerprint:string;sceneId:string;assetIds:string[];purpose:'supporting-reference';modelRequests:0;}
export interface CreativeTask {
  id: string; tool: string; prompt: string; assetIds: string[]; settings: Record<string, unknown>;
  skill?:string;roleIds?:string[];
  status: TaskStatus; progress: number; stage: string; outputs: Asset[]; text?: string; error?: string;
  mode: 'mock' | 'live' | 'local'; createdAt: string; updatedAt: string; metadata?: Record<string, unknown>;
  retryOf?: string;
  events?: {time:string;message:string;progress:number}[];
  imagePlan?: ImageSetPlan; planConfirmed?: boolean; modules?:{name:string;count:number}[];
  assetRoles?:Record<string,string>; moduleIndex?:number; itemIndex?:number; sourceImageId?:string; editInstruction?:string;
  directorPlan?:DirectorPlan;
  directorReferenceRepair?:DirectorReferenceRepair;
  clips?:{id:string;start:number;end?:number;speed:number;volume:number}[];
  recovery?: {available:boolean;requiresNewSubmissions:boolean;unsubmittedSteps:string[];reason?:string;code?:string;
    directorReferenceRepair?:{fingerprint:string;missingAssetIds:string[];scenes:{id:string;title:string;start:number;end:number}[]}};
}
export interface QuotePricing {
  kind?:'text'|'image'|'video';currency:'CNY';totalRmb:number;reservedRmb:number;estimated?:boolean;policyVersion?:string;
  markupRmb?:number;creditsPerCny?:number;credits?:number;reservedCredits?:number;maxInputTokens?:number;maxOutputTokens?:number;
  inputMode?:'prepared-media';imageCount?:number;imageInputTokenUpperBound?:number;
  ratesPerMillionTokens?:{offPeak:{cacheHit:number;cacheMiss:number;output:number};peak:{cacheHit:number;cacheMiss:number;output:number}};
  precision?:{moneyScale:number;creditDecimals:number;creditRounding:string};
  actualUsage?:{prompt_tokens:number;prompt_cache_hit_tokens:number;prompt_cache_miss_tokens:number;completion_tokens:number;total_tokens:number};actualRatePeriod?:'peak'|'offPeak';
}
export interface Quote {
  enabled: boolean; chargeable: boolean; credits: number; availableCredits: number;
  sufficientBalance: boolean; fingerprint: string; reason?: string;
  components?: {unit:string;quantity:number;unitPrice:number;credits:number}[];
  tool?: string; modelId?: string;
  pricing?:QuotePricing;
}
