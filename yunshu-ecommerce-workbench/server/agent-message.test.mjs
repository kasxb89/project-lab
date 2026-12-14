import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const source=await readFile(new URL('../src/AgentMessage.tsx',import.meta.url),'utf8');
const javascript=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.React}}).outputText;
const exports={};new Function('require','exports','React',javascript)(name=>name==='react'?React:{},exports,React);
const AgentMessage=exports.default,href=exports.agentMessageHref;
const render=text=>renderToStaticMarkup(React.createElement(AgentMessage,{text}));
const walk=node=>!React.isValidElement(node)?[]:[node,...React.Children.toArray(node.props.children).flatMap(walk)];
const nodes=text=>walk(AgentMessage({text}));
const plain=node=>typeof node==='string'||typeof node==='number'?String(node):React.isValidElement(node)?React.Children.toArray(node.props.children).map(plain).join(''):'';

test('Agent 回复按段落与换行呈现，常用标题/加粗/斜体/行内 code 保留原内容',()=>{
  const tree=nodes('# 标题\n\n第一段\n第二行 **重点**、*斜体*、_强调_、`a < b`。\n\n## C#\n### 三级\n#### 四级');
  assert.equal(tree.filter(node=>node.type==='p').length,1);assert.equal(tree.filter(node=>node.type==='br').length,1);assert.equal(tree.find(node=>node.type==='strong').props.children[0],'重点');
  assert.equal(tree.filter(node=>node.type==='em').length,2);assert.equal(plain(tree.find(node=>node.type==='code')),'a < b');assert.equal(plain(tree.find(node=>node.type==='h2')),'C#');for(const tag of['h1','h2','h3','h4'])assert(tree.some(node=>node.type===tag));
  assert.match(render('foo_bar_baz 与 \\*原样星号\\*'),/foo_bar_baz 与 \*原样星号\*/);
  const root=AgentMessage({text:'段落',className:'agc-assistant-text'});assert.equal(root.props.className,'agent-message agc-assistant-text');
});

test('增强计划的无序/有序列表、连续编号和嵌套子项生成语义化结构',()=>{
  const tree=nodes('方案：\n- **主体**：保留杯型\n- 光线：柔和\n  - 子项：侧光\n\n3. 第三步\n4. 第四步\n\n结束。');
  const lists=tree.filter(node=>['ul','ol'].includes(node.type));assert.equal(lists.length,3);assert.equal(lists.find(node=>node.type==='ol').props.start,3);assert.equal(tree.filter(node=>node.type==='li').length,5);
  assert.equal(plain(tree.find(node=>node.type==='li')),'主体：保留杯型');assert(plain(tree.at(-1)).includes('结束。'));
});

test('围栏代码原样显示 HTML/Markdown、不执行或误转格式；引用支持段落和列表',()=>{
  const text='```html\n<script>alert(1)</script>\n**不是加粗**\n```\n\n> 引用 **重点**\n>\n> - 引用列表';
  const tree=nodes(text),pre=tree.find(node=>node.type==='pre'),code=walk(pre).find(node=>node.type==='code');assert.equal(code.props['data-language'],'html');assert.equal(plain(code),'<script>alert(1)</script>\n**不是加粗**');assert(!walk(pre).some(node=>node.type==='strong'));
  const quote=tree.find(node=>node.type==='blockquote');assert(quote);assert(walk(quote).some(node=>node.type==='ul'));assert(walk(quote).some(node=>node.type==='strong'));
  const html=render(text);assert(!html.includes('<script>'));assert(html.includes('&lt;script&gt;'));assert(!html.includes('dangerouslySetInnerHTML'));
  assert(nodes('~~~js\nconst x = 1;\n~~~').some(node=>node.type==='pre'));
});

test('只允许明确的 HTTP/HTTPS/mailto 链接；安全链接带隔离与无 referrer 属性',()=>{
  for(const value of['https://example.com/a_(b)?q=1','http://example.com/path','mailto:hello@example.com?subject=Hi'])assert.equal(href(value),new URL(value).href);
  const tree=nodes('[站点](https://example.com/a_(b)) [邮箱](mailto:hi@example.com) <https://example.org>'),anchors=tree.filter(node=>node.type==='a');assert.equal(anchors.length,3);
  for(const anchor of anchors){assert.equal(anchor.props.rel,'noopener noreferrer');assert.equal(anchor.props.referrerPolicy,'no-referrer');}
  assert.equal(anchors[0].props.href,'https://example.com/a_(b)');assert.equal(anchors[1].props.target,undefined);assert.equal(anchors[2].props.target,'_blank');
});

test('XSS/危险 URL/原始 HTML 全是可见文字，不会创建脚本、iframe、图片或危险 anchor',()=>{
  const attacks=['javascript:alert(1)','JaVaScRiPt:alert(1)','data:text/html,<script>alert(1)</script>','vbscript:msgbox(1)','//evil.example','/private/path','https://user:password@evil.example','https://example.com/%0aevil','mailto:test@example.com%0d%0aBCC:evil@example.com','https://example.com\\@evil.example','https://example.com/<svg>',' https://example.com','https://example.com\n'];
  for(const target of attacks){assert.equal(href(target),null);assert.equal(nodes('[危险]('+target+')').some(node=>node.type==='a'),false);}
  const raw='<script>alert(1)</script><img src="https://evil.example/pixel" onerror="alert(1)"><iframe srcdoc="x"></iframe>';
  const tree=nodes(raw),html=render(raw);assert(!tree.some(node=>['script','img','iframe','video','audio','object','embed'].includes(node.type)));assert(!html.includes('<script>'));assert(!html.includes('<img'));assert(html.includes('&lt;script&gt;'));assert(plain(tree[0]).includes(raw));
  assert(!source.includes('dangerouslySetInnerHTML'));assert(!source.includes('fetch('));
});

test('Markdown 图片（远程/data/追踪像素）和未知语法保持文字，不产生资源加载元素',()=>{
  const input='![跟踪](https://evil.example/pixel)\n![数据](data:image/svg+xml,<svg/onload=alert(1)>)\n~~未知删除线~~\n| 表格 | 原文 |\n##### 未支持标题';
  const tree=nodes(input);assert.equal(tree.some(node=>node.type==='img'||node.type==='a'),false);assert(plain(tree[0]).includes('![跟踪](https://evil.example/pixel)'));assert(render(input).includes('~~未知删除线~~'));assert(render(input).includes('##### 未支持标题'));
  const unfinished='```unknown\n未完成围栏\n**仍为原文**';assert.equal(plain(AgentMessage({text:unfinished})),unfinished);assert.equal(nodes(unfinished).some(node=>node.type==='strong'),false);
});

test('过深或畸形输入有界处理，原文字不丢失且不会生成空链接',()=>{
  const malformed='['.repeat(12000)+'](javascript:alert(1))',start=performance.now(),tree=AgentMessage({text:malformed});assert.equal(plain(tree),malformed);assert(performance.now()-start<1500);assert(!walk(tree).some(node=>node.type==='a'));assert.equal(nodes('[](https://example.com)').some(node=>node.type==='a'),false);
  const input='> '.repeat(30)+'深层引用';assert(plain(AgentMessage({text:input})).includes('深层引用'));
});
