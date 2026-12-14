export function parseEditorTimecode(input:unknown,fps?:number):number|null;
export type EditorShortcut = 'save'|'play'|'previousSecond'|'nextSecond'|'previousFrame'|'nextFrame'|'cut'|'redo'|'undo'|'delete';
export function editorShortcutAction(event:{key?:string;code?:string;metaKey?:boolean;ctrlKey?:boolean;altKey?:boolean;shiftKey?:boolean;isComposing?:boolean;defaultPrevented?:boolean},context?:{blocked?:boolean;editable?:boolean;interactive?:boolean;nativePreview?:boolean}):EditorShortcut|null;
