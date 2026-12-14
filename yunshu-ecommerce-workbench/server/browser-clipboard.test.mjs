import test from 'node:test';
import assert from 'node:assert/strict';
import { copyBrowserText } from '../src/browser-clipboard.mjs';

function lanDocument({ accepted = true, copyError } = {}) {
  const nodes = [], copied = [], events = [];
  const originalRange = { id: 'prompt-selection', cloneRange() { return this; } };
  const selection = {
    ranges: [originalRange], get rangeCount() { return this.ranges.length; },
    getRangeAt(index) { return this.ranges[index]; },
    removeAllRanges() { this.ranges = []; }, addRange(range) { this.ranges.push(range); },
  };
  const editor = {
    isConnected: true, selectionStart: 2, selectionEnd: 6, selectionDirection: 'backward',
    focus() { doc.activeElement = this; events.push('editor-focused'); },
    setSelectionRange(start, end, direction) { this.selectionStart = start; this.selectionEnd = end; this.selectionDirection = direction; },
  };
  const doc = {
    activeElement: editor,
    body: { appendChild(node) { nodes.push(node); } },
    getSelection() { return selection; },
    createElement(tag) {
      assert.equal(tag, 'textarea');
      return {
        style: {}, value: '', setAttribute() {},
        focus() { doc.activeElement = this; },
        select() { selection.ranges = []; this.selectedStart = 0; this.selectedEnd = this.value.length; },
        setSelectionRange(start, end) { this.selectedStart = start; this.selectedEnd = end; },
        remove() { nodes.splice(nodes.indexOf(this), 1); },
      };
    },
    execCommand(command) {
      assert.equal(command, 'copy');
      events.push('copy');
      if (copyError) throw copyError;
      if (accepted) copied.push(doc.activeElement.value.slice(doc.activeElement.selectedStart, doc.activeElement.selectedEnd));
      return accepted;
    },
  };
  return { doc, nodes, copied, events, editor, selection, originalRange };
}

test('HTTP LAN absence of clipboard copies synchronously within the button activation', async () => {
  const page = lanDocument();
  const content = '商品文案\n保持杯身图案 ☕️';
  const result = copyBrowserText(content, { navigator: {}, document: page.doc });
  assert.deepEqual(page.copied, [content]);
  await result;
  assert.deepEqual(page.nodes, []);
});

test('successful secure clipboard keeps its receiver and does not change the editor', async () => {
  const page = lanDocument(), copied = [];
  const clipboard = { async writeText(text) { assert.equal(this, clipboard); copied.push(text); } };
  await copyBrowserText('https://example.test/canvas?share=one', { navigator: { clipboard }, document: page.doc });
  assert.deepEqual(copied, ['https://example.test/canvas?share=one']);
  assert.deepEqual(page.events, []);
  assert.equal(page.doc.activeElement, page.editor);
});

test('denied secure clipboard falls back and restores input focus and selections', async () => {
  const page = lanDocument();
  await copyBrowserText('当前脚本', { navigator: { clipboard: { async writeText() { throw new Error('Permission denied'); } } }, document: page.doc });
  assert.deepEqual(page.copied, ['当前脚本']);
  assert.equal(page.doc.activeElement, page.editor);
  assert.deepEqual([page.editor.selectionStart, page.editor.selectionEnd, page.editor.selectionDirection], [2, 6, 'backward']);
  assert.deepEqual(page.selection.ranges, [page.originalRange]);
  assert.deepEqual(page.nodes, []);
});

test('browser copy refusal rejects, restores editor state, and never reports a copy', async () => {
  const page = lanDocument({ accepted: false });
  await assert.rejects(copyBrowserText('不可复制', { document: page.doc }), /rejected/);
  assert.deepEqual(page.copied, []);
  assert.deepEqual(page.nodes, []);
  assert.equal(page.doc.activeElement, page.editor);
  assert.deepEqual(page.selection.ranges, [page.originalRange]);
});

test('thrown legacy copy errors clean up the temporary field', async () => {
  const error = new Error('Browser disallowed copy'), page = lanDocument({ copyError: error });
  await assert.rejects(copyBrowserText('脚本', { document: page.doc }), reason => reason === error);
  assert.deepEqual(page.nodes, []);
  assert.equal(page.doc.activeElement, page.editor);
});

test('missing clipboard APIs give a catchable failure instead of false success', async () => {
  await assert.rejects(copyBrowserText('文案', {}), /unavailable/);
  await assert.rejects(copyBrowserText('文案', { document: { body: {} } }), /unavailable/);
});

test('non-text clipboard input is rejected before any browser mutation', async () => {
  const page = lanDocument();
  await assert.rejects(copyBrowserText(undefined, { document: page.doc }), TypeError);
  assert.deepEqual(page.events, []);
  assert.deepEqual(page.nodes, []);
});

test('copying does not require an active editor or an existing document selection', async () => {
  const page = lanDocument();
  page.doc.activeElement = null;
  page.doc.getSelection = () => null;
  await copyBrowserText('', { document: page.doc });
  assert.deepEqual(page.copied, ['']);
  assert.deepEqual(page.nodes, []);
});
