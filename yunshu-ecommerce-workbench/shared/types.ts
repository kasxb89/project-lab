export type AssetKind = 'image' | 'reference' | 'product' | 'person' | 'background' | 'audio' | 'frame';
export type MaterialRole = 'product' | 'person' | 'background' | 'audio' | 'reference' | 'character-reference' | 'style-reference';
export interface RoleVoice { id: string; provider: string; model: string; referenceText: string; createdAt?: string; }
export interface Voiceover { assetId: string; roleId: string; voiceId: string; language?: string; text: string; duration: number; fingerprint: string; }
export type ProjectStatus = 'draft' | 'analyzing' | 'review' | 'generating' | 'completed' | 'failed' | 'cancelled';
export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
export type JobKind = 'analysis' | 'generation';
export interface Asset {
  id: string; kind: AssetKind; name: string; url: string; mime: string; size: number;
  duration?: number; width?: number; height?: number; fps?: number; createdAt: string;
  timestamp?: number; alias?: string; source?: 'upload' | 'generated';
  libraryId?: string | null; archived?: boolean;
  tool?: string; taskId?: string; moduleIndex?: number; itemIndex?: number; module?: string;
  origin?: 'example'; exampleSource?: string;
  processing?: { method: string; tool: string; sourceAssetIds: string[]; label: string };
}
export interface Scene {
  id: string; start: number; end: number; title: string; description: string;
  dialogue: string; camera: string; replacementPrompt: string; frameId?: string;
  sourceStart?: number; sourceEnd?: number; assetIds?: string[];
  shotSize?: string; action?: string; expression?: string; props?: string; sound?: string; marketingRole?: string;
  dialogueStatus?: 'recognized' | 'silent' | 'uncertain' | 'transcribed' | 'pending';
}
export interface Analysis {
  summary: string; scenes: Scene[]; notes: string[]; mode: 'mock' | 'live' | 'manual';
  analysisModel?: string; sourceDuration?: number; targetDuration?: number;
  analysisProvider?: string; analysisMethod?: 'native-video' | 'sampled-frames'; audioAnalyzed?: boolean; audioTranscribed?: boolean; videoFps?: number; usage?: Record<string, number>;
}
export interface VideoSettings {
  ratio: '9:16' | '16:9' | '1:1' | '3:4' | '4:3' | '21:9';
  resolution: '480p' | '720p' | '768P' | '1080p' | '2K';
  duration: number; audio: boolean; videoModel: string; imageModel: string;
}
export interface CloneOptions {
  preserveCamera: boolean; preserveMotion: boolean; preserveDialogue: boolean; removeText: boolean;
}
export interface Project {
  id: string; title: string; createdAt: string; updatedAt: string; status: ProjectStatus;
  referenceId?: string; assetIds: string[]; frameIds: string[]; instruction: string;
  settings: VideoSettings; options: CloneOptions; analysis?: Analysis; result?: Result;
  sceneOutputs?: Record<string, SceneOutput>;
  assetRoles?: Record<string, MaterialRole>; roleIds?: string[];
  speech?: { enabled: boolean; roleId: string; replaceAudio: boolean }; voiceovers?: Record<string, Voiceover>;
}
export interface SceneOutput { sceneId: string; fingerprint: string; imageUrl?: string; videoUrl?: string; duration?: number; mode: 'mock' | 'live'; updatedAt: string; label?: string; }
export interface GenerationOperation { phase: 'images' | 'videos' | 'compose' | 'all'; sceneId?: string; }
export interface Result {
  videoUrl: string; mode: 'mock' | 'live'; label: string; prompt: string;
  manifestUrl?: string; completedAt: string;
}
export interface JobEvent { time: string; message: string; progress: number }
export interface Job {
  mode?: 'mock' | 'live';
  id: string; projectId: string; kind: JobKind; status: JobStatus; progress: number;
  stage: string; createdAt: string; updatedAt: string; events: JobEvent[];
  error?: string; result?: Result; snapshot: Project;
  operation?: GenerationOperation; sceneOutputs?: Record<string, SceneOutput>; manifestUrl?: string;
  checkpoint?: { imageTasks: Record<string, string>; imageOutputs: Record<string, { taskId?: string; prompt: string; imageUrl: string; start: number; end: number }>; imagePending?: string[]; videoPending?: boolean; videoTaskId?: string; staged?: Record<string, unknown> };
  providerIdentity?: { imageProvider: 'toapis' | 'poryf'; imageModel: string; videoModel: string; version?: number; imageFingerprint?: string; videoFingerprint?: string; imageFallbackFingerprint?: string };
  resumeFeeNotice?: string;
}
export interface ProviderInfo {
  mode: 'mock' | 'live'; imageModel: string; videoModel: string; configured: boolean;
  analysisMode?: 'mock' | 'live' | 'unavailable';
  analysisConfigured?: boolean; analysisModel?: string;
  imageProvider?: 'toapis' | 'poryf';
  speech?: { provider: string; model?: string; configured: boolean; authConfigured?: boolean; endpoint?: string };
  missing?: string[];
  limits?: { maxDuration: number; highResolutionMaxDuration: number; maxReferenceDuration: number; maxScenes: number };
  stagedLimits?: { maxDuration: number; maxReferenceDuration: number; maxScenes: number; maxSceneDuration: number; highResolutionMaxSceneDuration: number };
}
export interface ModelCapabilities {
  ratios: string[]; resolutions: string[]; durations: number[];
  maxImages: number; maxVideos: number; maxAudio: number;
  maxGenerationDuration?: number; maxReferenceDuration?: number; audioOnly?: boolean;
  characterReplacement?: {maxImages:1;maxVideos:1;minSourceDuration:number;maxSourceDuration:number;sourceRatio?:boolean;sourceDuration?:boolean};
  generationDurationLimits?: Record<string,{min:number;max:number}>;
  staged?: {maxTargetDuration:number;maxSegments:number;minSegmentDuration:number;maxSegmentDuration:number;orderedComposition?:boolean};
  qualities?: string[];
  outputFormats?: string[];
  audioControl?: boolean;
  outputCount?: { min: number; max: number; default?: number };
  promptOptional?: boolean;
  advanced?: {
    automaticDuration: boolean; taskTypes: string[]; draft: boolean;
    draftResolution?: string; draftFinalResolution?: string; outputFormats: string[];
    seed?: { min: number; max: number }; promptExtend: boolean; returnLastFrame: boolean;
    watermark: boolean; webSearch: boolean; priority?: { min: number; max: number };
    executionExpiresAfter?: { min: number; max: number };
  };
}
export type ModelParameterValue = string | number | boolean | (string | number | boolean)[];
export interface ModelParameterField {
  type: 'enum' | 'multi_enum' | 'bool' | 'int' | 'float' | 'number' | 'string' | 'upload' | string;
  label?: string | { zh?: string; en?: string };
  description?: string;
  required?: boolean;
  default?: ModelParameterValue;
  enum?: (string | number | boolean)[];
  options?: { value: string | number | boolean; label?: string; description?: string; is_default?: boolean; ref_min?: number; available_when?: Record<string, ModelParameterValue> }[];
  available_when?: Record<string, ModelParameterValue>;
  enum_values_by_quality?: Record<string, (string | number | boolean)[]>;
  min?: number; max?: number; step?: number;
  max_items?: number; max_items_by_mode?: Record<string, number>;
  accept_formats?: string[]; max_bytes?: number;
  min_duration_sec?: number; max_total_duration_sec?: number;
  min_edge_px?: number; max_edge_px?: number;
  requires_visual_reference?: boolean;
  always_on?: boolean;
  ui_widget?: string;
}
export interface ModelDescriptor {
  id: string; name: string; kind: 'image' | 'video' | 'text' | 'audio'; provider: string; protocol: string;
  capabilities: ModelCapabilities; capabilitiesSource: 'preview' | 'native' | 'configured';
  configured: boolean; configurationStatus: 'ready' | 'missing-credentials' | 'mapping-required';
  executionMode: 'mock' | 'live' | 'unavailable'; mockReason?: string;
  paramSchema?: Record<string, ModelParameterField>;
  upstreamModelId?: string;
  paramLinkages?: {control_param:string;control_value:ModelParameterValue;action:string;affected_param:string;affected_values?:ModelParameterValue[];reason?:string}[];
  billingMode?: string; billingUnit?: string; description?: string; maxPromptChars?: number;
  executionIssues?: {mode:string;message:string}[];
  retailOffers?: {id:string;params:Record<string,ModelParameterValue>;unit:string;retailCny?:number;retailTotalCny?:number;nativeQuantity?:number;rates?:Record<string,number>}[];
}
export interface ModelCatalog { images: ModelDescriptor[]; videos: ModelDescriptor[]; texts?:ModelDescriptor[]; audios?:ModelDescriptor[]; }
export const DEFAULT_SETTINGS: VideoSettings = {
  ratio: '9:16', resolution: '768P', duration: 12, audio: true,
  videoModel: 'MiniMax-H3', imageModel: 'gpt-image-2',
};
export const DEFAULT_OPTIONS: CloneOptions = {
  preserveCamera: true, preserveMotion: true, preserveDialogue: true, removeText: true,
};
