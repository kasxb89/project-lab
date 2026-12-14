const modes = new Set(['watermark', 'subtitle']);
const bindingOf = clip => clip ? {clipUid:clip.uid,sourceId:clip.id} : undefined;
const sameBinding = (left,right) => !!left && !!right && left.clipUid === right.clipUid && left.sourceId === right.sourceId;
const validBoundClip = draft => draft.clips?.find(clip => sameBinding(draft.editorRegionBinding,bindingOf(clip)));
const hasRegions = draft => draft.regions?.length || Object.values(draft.editorRegions || {}).some(regions => regions?.length);

export function editorRegionSelectionAfterRestore(draft, selectedUid = '') {
  const bound = validBoundClip(draft);
  if (bound) return bound.uid;
  return [...(draft.clips || []),...(draft.audioTracks || [])].some(clip => clip.uid === selectedUid) ? selectedUid : '';
}

// Focus, preview playhead, and an empty selection are not changes to the region's
// source. Persist its actual clip/source binding with the rest of the draft.
export function transitionEditorRegions(draft, clip, mode, createId = () => crypto.randomUUID()) {
  if (!clip) return null;
  const target = bindingOf(clip);
  let binding = draft.editorRegionBinding;
  // Older single-clip drafts have an unambiguous owner for their saved regions.
  if (!binding && draft.clips?.length === 1 && hasRegions(draft)) binding = bindingOf(draft.clips[0]);
  const activeMode = modes.has(mode) ? mode : undefined;
  const defaultRegions = () => [{id:createId(),unit:'normalized',x:activeMode === 'subtitle' ? .05 : .78,y:activeMode === 'subtitle' ? .78 : .04,width:activeMode === 'subtitle' ? .9 : .18,height:activeMode === 'subtitle' ? .17 : .1}];
  if (!sameBinding(binding,target)) {
    const regions = activeMode ? defaultRegions() : [];
    return {editorRegionBinding:target,editorRegionTab:activeMode,editorRegions:activeMode ? {[activeMode]:regions} : {},regions};
  }
  const bindingPatch = draft.editorRegionBinding ? {} : {editorRegionBinding:target};
  if (!activeMode) return Object.keys(bindingPatch).length ? bindingPatch : null;
  const cached = {...draft.editorRegions};
  if (modes.has(draft.editorRegionTab) && draft.regions?.length) cached[draft.editorRegionTab] = draft.regions;
  else if (!draft.editorRegionTab && draft.regions?.length) cached[activeMode] = draft.regions;
  const regions = cached[activeMode]?.length ? cached[activeMode] : defaultRegions();
  cached[activeMode] = regions;
  return {...bindingPatch,editorRegionTab:activeMode,editorRegions:cached,regions};
}

export function editorRegionsMatchClip(draft, clip) {
  return !!clip && sameBinding(draft.editorRegionBinding,bindingOf(clip));
}
