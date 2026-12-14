/** Schedule only dependency-ready nodes. Already started work is never retried. */
export async function runCanvasDag({ nodes, selectedIds = nodes.map(node => node.id), concurrency = 16, execute, isStopped = () => false, onFailure = () => {} }) {
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16) throw new Error('画布并发需为1–16');
  const byId = new Map(nodes.map(node => [node.id, node])), ordered = [], visiting = new Set(), visited = new Set();
  const visit = id => {
    if (visited.has(id)) return;
    if (visiting.has(id)) throw new Error('节点依赖形成循环，请移除循环连接');
    const node = byId.get(id); if (!node) throw new Error('引用的输入节点已不存在');
    visiting.add(id); for (const parent of node.dependencies || []) visit(parent); visiting.delete(id); visited.add(id); ordered.push(id);
  };
  selectedIds.forEach(visit);
  const pending = new Set(ordered), done = new Set(), active = new Map(); let failure;
  const failed = reason => { if (!failure) { failure = reason instanceof Error ? reason : new Error(String(reason)); onFailure(failure); } };
  while (pending.size || active.size) {
    if (isStopped()) failed(new Error('已停止后续派发；已提交任务仍在服务端运行，可从原节点查询或恢复。'));
    if (!failure) for (const id of pending) {
      if (active.size >= concurrency) break;
      if (!(byId.get(id).dependencies || []).every(parent => done.has(parent))) continue;
      pending.delete(id);
      const work = Promise.resolve().then(() => { if (failure || isStopped()) throw failure || new Error('已停止后续派发；已提交任务可从原节点查询。'); return execute(id); }).then(() => done.add(id), failed).finally(() => active.delete(id));
      active.set(id, work);
    }
    if (!active.size) {
      if (failure) break;
      if (pending.size) throw new Error('工作流依赖未完成，未派发下游节点');
      break;
    }
    await Promise.race(active.values());
  }
  if (failure) throw failure;
  return [...done];
}
