export type ProcessingTool = 'editor' | 'quality' | 'erase' | 'face-privacy';

/** Filter a shared processing draft to its tool's request contract without changing values. */
export function processingTaskSettings(tool: ProcessingTool, rawSettings?: object): Record<string, unknown>;
