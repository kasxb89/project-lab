import { realpathSync, lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, relative, resolve, dirname, basename, join } from 'node:path';

function forbidden() {
  const error = new Error('正式服务只支持 live 模式；模拟适配器仅限隔离的自动化测试。');
  error.code = 'PROVIDER_MODE_FORBIDDEN';
  return error;
}

/** The executable entry point never enables a simulated provider via environment. */
export function productionProviderMode(value) {
  if (value === undefined || value === '' || value === 'live') return 'live';
  throw forbidden();
}

/** Explicit fixture injection is allowed only in Node's test worker and real OS temp storage. */
export function assertProviderMode(mode = 'live', { dataDir } = {}) {
  if (mode === 'live') return mode;
  if (mode !== 'mock' || process.env.NODE_TEST_CONTEXT !== 'child-v8' || process.env.NODE_ENV === 'production' || typeof dataDir !== 'string') throw forbidden();
  let inside;
  try {
    let target = resolve(dataDir); const tail = [];
    for (;;) {
      try { target = join(realpathSync(target), ...tail); break; }
      catch (error) {
        if (error.code !== 'ENOENT' || dirname(target) === target) throw error;
        // An existing dangling symlink must not smuggle a nonexistent external target.
        try { if (lstatSync(target).isSymbolicLink()) throw forbidden(); }
        catch (probe) { if (probe.code !== 'ENOENT') throw probe; }
        tail.unshift(basename(target)); target = dirname(target);
      }
    }
    inside = relative(realpathSync(tmpdir()), target);
  }
  catch { throw forbidden(); }
  if (!inside || isAbsolute(inside) || inside === '..' || inside.startsWith('../') || inside.startsWith('..\\')) throw forbidden();
  return mode;
}
