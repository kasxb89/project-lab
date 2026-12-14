/** A base Agent URL always means a fresh conversation, including on Back. */
export function isAgentChatPath(path) {
  return /^\/agent-cloud(?:\/|$)/.test(String(path).split(/[?#]/)[0]);
}
export function agentSessionRoute(path) {
  const pathname = String(path).split(/[?#]/)[0];
  if (pathname === '/agent-cloud' || pathname === '/agent-cloud/') return { valid: true, id: '' };
  if (!isAgentChatPath(pathname)) return { valid: false, id: '' };
  try {
    const id = decodeURIComponent(pathname.slice('/agent-cloud/'.length));
    return /^[a-zA-Z0-9_-]{1,200}$/.test(id) ? { valid: true, id } : { valid: false, id: '' };
  } catch { return { valid: false, id: '' }; }
}
export function agentSessionPath(id = '') {
  return '/agent-cloud' + (id ? '/' + encodeURIComponent(id) : '');
}

/** Scope every response to the selection that started it. Reads are serialized,
 * and a mutation invalidates any GET already in flight, even if it resolves later. */
export function createAgentSessionState() {
  let id = '', epoch = 0, revision = 0, sequence = 0, reading = null, mutation = null;
  const current = token => !!token && token.id === id && token.epoch === epoch;
  return {
    select(next) { id = next; epoch++; revision++; reading = null; mutation = null; return { id, epoch }; },
    selection() { return { id, epoch }; },
    isCurrent: current,
    beginRead() {
      if (!id || reading || mutation) return null;
      reading = { id, epoch, revision, sequence: ++sequence };
      return reading;
    },
    acceptRead(token) { return current(token) && token === reading && token.revision === revision && !mutation; },
    finishRead(token) { if (reading === token) reading = null; },
    beginMutation() {
      reading = null;
      mutation = { id, epoch, revision: ++revision, sequence: ++sequence };
      return mutation;
    },
    acceptMutation(token) { return current(token) && token === mutation; },
    finishMutation(token) { if (mutation === token) { mutation = null; revision++; } },
  };
}
