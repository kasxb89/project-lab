import { mkdir, open, rename, unlink, readFile, writeFile, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const destination = resolve(root, '.models/media-ai');
export const models = [
  { name: 'realesr-general-x4v3.onnx', size: 4866428, sha256: 'a946f7a9397021b9b6b7e71df3d2821b04cc09ff244423b7ca79cb191ce4a00e',
    url: 'https://huggingface.co/skillsafe-ai/realesr-general-x4v3/resolve/042a40bc4c918349ad3e2e607a68ae509a4c27b5/model.onnx',
    license: 'BSD-3-Clause', card: 'https://huggingface.co/skillsafe-ai/realesr-general-x4v3/raw/042a40bc4c918349ad3e2e607a68ae509a4c27b5/README.md' },
  { name: 'lama-fp32.onnx', size: 208044816, sha256: '1faef5301d78db7dda502fe59966957ec4b79dd64e16f03ed96913c7a4eb68d6',
    url: 'https://huggingface.co/Carve/LaMa-ONNX/resolve/c3c0c9e468934d62e79c329e35d82dd09ff8c444/lama_fp32.onnx',
    license: 'Apache-2.0', card: 'https://huggingface.co/Carve/LaMa-ONNX/raw/c3c0c9e468934d62e79c329e35d82dd09ff8c444/README.md' },
];
await mkdir(destination, { recursive: true, mode: 0o700 });
for (const model of models) {
  const target = resolve(destination, model.name);
  try {
    const details = await stat(target);
    if (details.size === model.size && createHash('sha256').update(await readFile(target)).digest('hex') === model.sha256) { console.log(`${model.name}: verified existing model`); continue; }
  } catch { /* Download a fresh verified model. */ }
  const temporary = `${target}.download`; let handle;
  try {
    const response = await fetch(model.url, { signal: AbortSignal.timeout(600000) });
    if (!response.ok || !response.body) throw new Error(`Model download failed: HTTP ${response.status}`);
    handle = await open(temporary, 'w', 0o600); const hash = createHash('sha256'); let size = 0; let last = 0;
    for await (const bytes of response.body) {
      size += bytes.byteLength; if (size > model.size) throw new Error('Downloaded model exceeds pinned size');
      hash.update(bytes);
      let offset = 0;
      while (offset < bytes.byteLength) {
        const written = await handle.write(bytes, offset, bytes.byteLength - offset);
        if (!written.bytesWritten) throw new Error('Model file could not be fully written');
        offset += written.bytesWritten;
      }
      if (size - last >= 20 * 1024 * 1024) { console.log(`${model.name}: ${Math.round(size / 1024 / 1024)} MB`); last = size; }
    }
    if (size !== model.size || hash.digest('hex') !== model.sha256) throw new Error('Model size or SHA-256 verification failed');
    await handle.close(); handle = undefined; await rename(temporary, target);
    console.log(`${model.name}: downloaded and SHA-256 verified`);
  } finally { await handle?.close(); await unlink(temporary).catch(() => {}); }
}
await mkdir(resolve(destination, 'licenses'), { recursive: true });
for (const [name, url] of [
  ['Real-ESRGAN-BSD-3-Clause.txt', 'https://raw.githubusercontent.com/xinntao/Real-ESRGAN/a4abfb2979a7bbff3f69f58f58ae324608821e27/LICENSE'],
  ['LaMa-Apache-2.0.txt', 'https://raw.githubusercontent.com/advimman/lama/main/LICENSE'],
  ...models.map(model => [`${model.name}.model-card.md`, model.card]),
]) {
  const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
  const value = await response.text();
  if (!response.ok || !value.length || value.length > 100000) throw new Error('License or model card download failed');
  await writeFile(resolve(destination, 'licenses', name), value, { mode: 0o600 });
}
await writeFile(resolve(destination, 'manifest.json'), JSON.stringify({ models, installedAt: new Date().toISOString() }, null, 2), { mode: 0o600 });
console.log('Local AI media models ready. No cloud inference was called.');
