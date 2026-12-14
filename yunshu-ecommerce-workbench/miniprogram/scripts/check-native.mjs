import { execFileSync } from 'node:child_process';
import { accessSync, constants, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const compilerDirectories = [
  '/Applications/wechatwebdevtools.app/Contents/Resources/package.nw/node_modules/wcc-exec',
  '/Applications/wechatwebdevtools.app/Contents/Resources/app.asar.unpacked/node_modules/wcc-exec',
];
function compilerAvailable(directory) {
  return ['wcc', 'wcsc'].every(name => {
    try {
      const path = resolve(directory, name);
      if (!statSync(path).isFile()) return false;
      accessSync(path, constants.X_OK);
      return true;
    } catch { return false; }
  });
}
function compilerDirectory() {
  const explicit = process.env.YUNSHU_WECHAT_COMPILER_DIR;
  if (explicit) {
    if (!compilerAvailable(explicit)) throw new Error(`YUNSHU_WECHAT_COMPILER_DIR 指定目录缺少可执行的 wcc 或 wcsc：${explicit}`);
    return explicit;
  }
  const found = compilerDirectories.find(compilerAvailable);
  if (!found) throw new Error(`未找到微信原生编译器 wcc 和 wcsc。已检查：${compilerDirectories.join('、')}。请安装微信开发者工具，或设置 YUNSHU_WECHAT_COMPILER_DIR。`);
  return found;
}
const pages = JSON.parse(readFileSync(resolve(root, 'app.json'), 'utf8')).pages;
let work;
try {
  const vendor = compilerDirectory();
  work = mkdtempSync(resolve(tmpdir(), 'yunshu-native-check-'));
  execFileSync(resolve(vendor, 'wcc'), ['-o', resolve(work, 'templates.js'), ...pages.map(page => page + '.wxml')], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  // All styles are included together so shared @imports resolve exactly as in the project.
  execFileSync(resolve(vendor, 'wcsc'), ['-o', resolve(work, 'styles.js'), 'app.wxss', ...pages.map(page => page + '.wxss')], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  const result = { checkedAt: new Date().toISOString(), compilerDirectory: vendor, wxmlPages: pages.length, wxssFiles: pages.length + 1, wccPassed: true, wcscPassed: true, pages };
  if (process.argv[2]) writeFileSync(resolve(process.argv[2]), JSON.stringify(result, null, 2) + '\n');
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
} catch (error) {
  process.stderr.write(String(error.stderr || error.message) + '\n');
  process.exitCode = 1;
} finally { if (work) rmSync(work, { recursive: true, force: true }); }
