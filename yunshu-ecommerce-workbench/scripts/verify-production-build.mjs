import { readdir, readFile } from 'node:fs/promises';
import { resolve, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const privateDirectories = new Set(['verification', 'outputs', 'output', 'research', 'docs', 'server', 'scripts', 'backend', 'skills', 'test', 'tests', '__tests__', 'fixtures', 'demo']);
const demoEntrypoints = ['载入演示项目', 'createDemoMedia', '/demo/product.svg', '/demo/background.svg'];

/** Inspect only the build artifact; never loads configuration or contacts a service. */
export async function verifyProductionBuild(directory = resolve('dist')) {
  const root = resolve(directory), files = [];
  async function walk(folder) {
    for (const item of await readdir(folder, { withFileTypes: true })) {
      const path = join(folder, item.name), name = relative(root, path);
      if (item.isSymbolicLink()) throw new Error('发布产物不能包含符号链接：' + name);
      if (item.isDirectory()) {
        if (privateDirectories.has(item.name.toLowerCase())) throw new Error('发布产物包含非产品目录：' + name);
        await walk(path);
      } else {
        if (/\.test\.(?:[cm]?js|tsx?)$/i.test(item.name)) throw new Error('发布产物包含测试文件：' + name);
        files.push(name);
        if (/\.(?:js|html)$/i.test(item.name)) {
          const text = await readFile(path, 'utf8');
          for (const marker of demoEntrypoints) if (text.includes(marker)) throw new Error('发布产物残留演示生成入口：' + name);
        }
      }
    }
  }
  await walk(root);
  if (!files.includes('index.html') || !files.some(name => /^assets\/.+\.js$/.test(name))) throw new Error('发布产物缺少正式应用入口');
  return { status: 'passed', files: files.length, demoGenerationEntrypoints: 0, testAndPrivateDirectories: 0 };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  verifyProductionBuild(process.argv[2]).then(result => console.log(JSON.stringify(result))).catch(error => { console.error(error.message); process.exitCode = 1; });
}
