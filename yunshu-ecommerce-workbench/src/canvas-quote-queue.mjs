/** Serializes visible approvals while independent canvas nodes prepare in parallel. */
export function createCanvasQuoteQueue(onChange) {
  let pending = [];
  const publish = () => onChange(pending.map(({ id, title, quote, context }) => ({ id, title, quote: structuredClone(quote), ...(context?{context:structuredClone(context)}:{}) })));
  return {
    request(title, quote, context) {
      return new Promise((resolve, reject) => { pending.push({ id: crypto.randomUUID(), title, quote: structuredClone(quote), ...(context?{context:structuredClone(context)}:{}), resolve, reject }); publish(); });
    },
    approve(id) {
      if (!pending.length || pending[0].id !== id) return false;
      const entry = pending.shift(); publish(); entry.resolve(structuredClone(entry.quote)); return true;
    },
    refresh(id) {
      if (!pending.length || pending[0].id !== id) return false;
      const entry = pending.shift(); publish(); entry.resolve(undefined); return true;
    },
    cancel(reason = new Error('已取消未确认的生成请求')) {
      const entries = pending; pending = []; publish(); for (const entry of entries) entry.reject(reason);
    },
  };
}
