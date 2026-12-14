export interface EditorRegion {id:string;unit:'normalized';x:number;y:number;width:number;height:number}
export interface EditorRegionBinding {clipUid:string;sourceId:string}
export interface RegionClip {uid:string;id:string}
export interface EditorRegionState {clips:RegionClip[];audioTracks?:RegionClip[];regions:EditorRegion[];editorRegionBinding?:EditorRegionBinding;editorRegionTab?:'watermark'|'subtitle';editorRegions?:{watermark?:EditorRegion[];subtitle?:EditorRegion[]}}
export function editorRegionSelectionAfterRestore(draft:EditorRegionState,selectedUid?:string):string;
export function transitionEditorRegions(draft:EditorRegionState,clip:RegionClip|undefined,mode?:string,createId?:()=>string):Partial<Pick<EditorRegionState,'editorRegionBinding'|'editorRegionTab'|'editorRegions'|'regions'>>|null;
export function editorRegionsMatchClip(draft:EditorRegionState,clip:RegionClip|undefined):boolean;
