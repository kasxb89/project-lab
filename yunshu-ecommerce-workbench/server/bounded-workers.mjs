import { withMediaAdmissionGroup, failMediaAdmissionGroup } from './media-concurrency.mjs';

/** Ordered, bounded workers. A failure stops new work, but every started task
 * is awaited so callers can persist accepted upstream IDs before returning. */
export async function boundedMap(items, limit, work, { signal } = {}) {
  if (!Array.isArray(items) || !Number.isInteger(limit) || limit < 1 || limit > 16 || typeof work !== 'function') throw new Error('并发处理需为1–16个工作槽');
  return withMediaAdmissionGroup(async () => {
  const results = new Array(items.length);
  let cursor = 0, failed = false, failure;
  async function worker() {
    while (!failed) {
      let index;
      try {
        signal?.throwIfAborted();
        index = cursor++;
        if (index >= items.length) return;
        results[index] = await work(items[index], index);
      } catch (error) { if (!failed) { failed = true; failure = error; failMediaAdmissionGroup(error); } }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (failed) throw failure;
  signal?.throwIfAborted();
  return results;
  });
}
