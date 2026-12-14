// Planning consumes the creative target, not a media provider's generation tier.
export function planningSettings(input, tool) {
  if (!['director', 'image-plan'].includes(tool) || !input || typeof input !== 'object' || Array.isArray(input)) return input;
  const result = Object.fromEntries(['modelId', 'ratio', 'resolution', 'duration', 'audio', 'language', 'visualOnly', 'cloneReconstruction'].filter(key => input[key] !== undefined).map(key => [key, input[key]]));
  if (tool === 'director' && input.targetDuration !== undefined) result.duration = input.targetDuration;
  return result;
}
