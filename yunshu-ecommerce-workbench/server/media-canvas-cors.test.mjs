import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import React from 'react';
import ts from 'typescript';

async function load(file, name, context) {
  const source = await readFile(new URL('../src/' + file, import.meta.url), 'utf8');
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  assert.equal(ast.parseDiagnostics.length, 0);
  const declaration = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
  assert.ok(declaration);
  const code = ts.transpileModule(declaration.getText(ast), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.React } }).outputText;
  return { ast, declaration, fn: new Function(...Object.keys(context), code + ';return ' + name)(...Object.values(context)) };
}

test('image decoding opts into anonymous CORS before assigning the source used by region-edit canvas', async () => {
  const operations = [], cleared = [];
  class Image {
    set crossOrigin(value) { this.cors = value; operations.push(['crossOrigin', value]); }
    get crossOrigin() { return this.cors; }
    set src(value) { operations.push(['src', value]); assert.equal(this.crossOrigin, 'anonymous'); queueMicrotask(() => this.onload()); }
  }
  const { fn: decodeImage } = await load('ImageRegionEditor.tsx', 'decodeImage', { Image, setTimeout: () => 42, clearTimeout: value => cleared.push(value) });
  const url = '/api/assets/11111111-1111-4111-8111-111111111111/file';
  const result = await decodeImage(url);
  assert.ok(result instanceof Image);
  assert.deepEqual(operations, [['crossOrigin', 'anonymous'], ['src', url]]);
  assert.deepEqual(cleared, [42]);
});

test('timeline video enables anonymous CORS before src and still exports its actual thumbnail frame', async () => {
  const thumbnails = [], drawCalls = [];
  const canvas = { width: 0, height: 0, getContext: () => ({ drawImage: (video, ...args) => { assert.equal(video.crossOrigin, 'anonymous'); drawCalls.push(args); } }), toDataURL: (mime, quality) => { assert.equal(drawCalls.length, 1); assert.equal(mime, 'image/jpeg'); assert.equal(quality, .75); return 'data:image/jpeg;base64,fixture'; } };
  const { fn: TimelineFilmstrip, ast, declaration } = await load('ProcessingWorkspace.tsx', 'TimelineFilmstrip', { React, useState: () => ['', value => thumbnails.push(value)], useEffect: () => {}, document: { createElement: kind => { assert.equal(kind, 'canvas'); return canvas; } } });
  const element = TimelineFilmstrip({ asset: { id: 'actual-video', url: '/api/assets/actual-video/file' }, start: 2 });
  const videoElement = React.Children.only(element.props.children);
  assert.equal(videoElement.type, 'video'); assert.equal(videoElement.props.crossOrigin, 'anonymous');
  assert.equal(videoElement.props.src, '/api/assets/actual-video/file');
  const videoNodes = []; const visit = node => { if (ts.isJsxSelfClosingElement(node) && node.tagName.getText(ast) === 'video') videoNodes.push(node); ts.forEachChild(node, visit); }; visit(declaration);
  const attributeNames = videoNodes[0].attributes.properties.map(node => node.name?.getText(ast));
  assert.ok(attributeNames.indexOf('crossOrigin') < attributeNames.indexOf('src'));
  const video = { crossOrigin: videoElement.props.crossOrigin, videoWidth: 640, videoHeight: 360, currentTime: 0, duration: 10 };
  videoElement.props.onLoadedMetadata({ currentTarget: video }); assert.equal(video.currentTime, 2);
  videoElement.props.onLoadedData({ currentTarget: video });
  assert.deepEqual(drawCalls, [[0, 0, 114, 64]]); assert.deepEqual(thumbnails, ['data:image/jpeg;base64,fixture']);
});
