export interface ProcessingToolLimits {
  maxSourcePixels?: number; maxOutputPixels?: number; maxDuration?: number;
  maxFrames?: number; maxTotalSourcePixels?: number; maxFps?: number;
}
export interface ProcessingInputInfo {
  limits?: ProcessingToolLimits;
  toolLimits?: Record<string, ProcessingToolLimits>;
  neuralFrameInterpolation?: boolean;
  interpolation?: { limits?: { maxDuration?: number; maxSourceFrames?: number; maxPixels?: number } };
}
export function processingInputLimitsHint(tool: string, info?: ProcessingInputInfo | null): string;
export function processingInputIssue(tool: string, source?: { width?: number; height?: number; duration?: number; fps?: number } | null, settings?: { processingMethod?: string; version?: string; fps?: string | number; ratio?: string; resolution?: string; neuralFrameInterpolation?: boolean }, info?: ProcessingInputInfo | null): string | null;
