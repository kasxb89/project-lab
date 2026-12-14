import { mkdtemp, lstat, readdir, readFile, writeFile, unlink, rmdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join, resolve, relative } from 'node:path';

/** Synthetic tests only. Callers name every generated leaf before disposal. */
export async function ownedTestScratch(prefix) {
  const configured = process.env.CODEX_TASK_SCRATCH;
  if (!configured) throw new Error('Synthetic media tests require a registered CODEX_TASK_SCRATCH directory');
  const root = resolve(configured), base = await lstat(root);
  if (!base.isDirectory() || base.isSymbolicLink()) throw new Error('CODEX_TASK_SCRATCH must be a real registered directory');
  const path = await mkdtemp(join(root, prefix)), identity = await lstat(path), receiptPath = path + '.receipt.json';
  const baseline = value => ({ dev: value.dev, inode: value.ino, uid: value.uid, ctimeMs: value.ctimeMs, size: value.size, mtimeMs: value.mtimeMs });
  const receipt = { task_id: 'ecommerce-full-link-20261210', owner: 'voice_role_link', path, status: 'active', ephemeral_disposable: true, origin: 'Generated synthetic role or speech fixture; pure in-memory maps, no database', baseline: baseline(identity), leaves: [] };
  await writeFile(receiptPath, JSON.stringify(receipt), { mode: 0o600, flag: 'wx' });
  return { path, async dispose(allowedLeaves, allowedDirectories = []) {
    const current = await lstat(path);
    if (!current.isDirectory() || current.isSymbolicLink() || current.dev !== identity.dev || current.ino !== identity.ino || current.uid !== identity.uid) throw new Error('Synthetic fixture identity changed; HOLD');
    const allowed = new Set(allowedLeaves), allowedFolders = new Set(allowedDirectories), files = [], directories = [];
    for (const leaf of allowed) { let folder = dirname(leaf); while (folder !== '.') { allowedFolders.add(folder); folder = dirname(folder); } }
    async function visit(folder) {
      for (const name of await readdir(folder)) {
        const target = join(folder, name), stat = await lstat(target), key = relative(path, target);
        if (stat.dev !== identity.dev || stat.uid !== identity.uid) throw new Error('Synthetic fixture crossed device/owner; HOLD');
        if (stat.isDirectory() && !stat.isSymbolicLink()) { if (!allowedFolders.has(key)) throw new Error('Unknown synthetic directory; HOLD'); await visit(target); directories.push({ path: target, stat }); }
        else {
          if (!allowed.has(key)) throw new Error('Unknown synthetic fixture leaf; HOLD');
          files.push({ path: target, stat, key, ...(stat.isFile() ? { sha256: createHash('sha256').update(await readFile(target)).digest('hex') } : {}) });
        }
      }
    }
    await visit(path);
    receipt.leaves = files.map(item => ({ path: item.path, type: item.stat.isSymbolicLink() ? 'synthetic-test-symlink' : 'synthetic-file', ...baseline(item.stat), ...(item.sha256 ? { sha256: item.sha256 } : {}) }));
    await writeFile(receiptPath, JSON.stringify(receipt), { mode: 0o600 });
    for (const item of files) {
      const stat = await lstat(item.path); if (stat.dev !== item.stat.dev || stat.ino !== item.stat.ino || stat.uid !== item.stat.uid) throw new Error('Synthetic leaf replaced during disposal; HOLD');
      await unlink(item.path); // Unlinks known test symlinks without following them.
    }
    for (const item of directories) { const stat = await lstat(item.path); if (stat.ino !== item.stat.ino || stat.dev !== item.stat.dev) throw new Error('Synthetic folder changed; HOLD'); await rmdir(item.path); }
    await rmdir(path); receipt.status = 'closed'; receipt.removedSyntheticBytes = files.reduce((sum, item) => sum + (item.stat.isFile() ? item.stat.size : 0), 0); receipt.leaves = []; await writeFile(receiptPath, JSON.stringify(receipt), { mode: 0o600 });
  } };
}

// Use an explicitly configured absolute directory for synthetic fixture files.
export function testScratchRoot() {
  const configured = process.env.CODEX_TASK_SCRATCH;
  if (!configured || resolve(configured) !== configured || dirname(configured) === configured) {
    throw new Error('Set CODEX_TASK_SCRATCH to a dedicated, absolute test directory');
  }
  return configured;
}
