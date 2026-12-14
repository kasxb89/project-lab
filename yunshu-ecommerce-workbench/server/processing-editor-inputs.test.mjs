import test from 'node:test';
import assert from 'node:assert/strict';
import {parseEditorTimecode,editorShortcutAction} from '../src/processing-editor-inputs.mjs';

test('剪辑时间码仅接受有效的秒数或分秒帧，拒绝溢出的秒和帧',()=>{
 assert.equal(parseEditorTimecode('01:02:15',30),62.5);
 assert.equal(parseEditorTimecode('00:01:59',60),1+59/60);
 assert.equal(parseEditorTimecode(' 3.25 '),3.25);assert.equal(parseEditorTimecode('.5'),.5);
 for(const invalid of ['00:99:99','00:60:00','00:00:30','-1','Infinity','','1:2:3'])assert.equal(parseEditorTimecode(invalid,30),null,invalid);
 assert.equal(parseEditorTimecode('00:00:59',30),null);assert.equal(parseEditorTimecode('00:00:00',0),null);
});

test('剪辑弹窗及素材预览不能通过键盘删除/切割底层时间线',()=>{
 for(const context of [{blocked:true},{nativePreview:true},{editable:true}])for(const event of [{key:'Delete'},{key:'b',ctrlKey:true},{key:'z',metaKey:true},{key:' ',code:'Space'}])assert.equal(editorShortcutAction(event,context),null);
 assert.equal(editorShortcutAction({key:' ',code:'Space'},{interactive:true}),null);
 assert.equal(editorShortcutAction({key:'Delete',isComposing:true}),null);
 assert.equal(editorShortcutAction({key:'Delete',defaultPrevented:true}),null);
});

test('时间线快捷键与原站一致，文本编辑保持原生undo但允许显式保存草稿',()=>{
 assert.equal(editorShortcutAction({key:' ',code:'Space'}),'play');
 assert.equal(editorShortcutAction({key:'ArrowLeft'}),'previousFrame');
 assert.equal(editorShortcutAction({key:'ArrowRight',shiftKey:true}),'nextSecond');
 assert.equal(editorShortcutAction({key:'b',metaKey:true}),'cut');
 assert.equal(editorShortcutAction({key:'z',ctrlKey:true}),'undo');
 assert.equal(editorShortcutAction({key:'Z',ctrlKey:true,shiftKey:true}),'redo');
 assert.equal(editorShortcutAction({key:'Backspace'}),'delete');
 assert.equal(editorShortcutAction({key:'s',metaKey:true},{editable:true}),'save');
 assert.equal(editorShortcutAction({key:'s',metaKey:true},{blocked:true}),null);
 assert.equal(editorShortcutAction({key:'ArrowLeft',altKey:true}),null);
 assert.equal(editorShortcutAction({key:'ArrowLeft',ctrlKey:true}),null);assert.equal(editorShortcutAction({key:'ArrowRight',metaKey:true}),null);assert.equal(editorShortcutAction({key:'ArrowLeft',ctrlKey:true,shiftKey:true}),null);
});
