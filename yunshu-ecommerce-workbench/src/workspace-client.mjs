let pageOwner = 'anonymous';
let initialized = false;

// A page keeps its verified workspace for its entire lifetime. Switching identity
// reloads the page, so late draft writes cannot adopt another account's session.
export function initializeWorkspaceClient(ownerId) {
  if (initialized) throw new Error('当前页面的工作区身份不能切换，请重新加载');
  if (typeof ownerId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(ownerId)) throw new Error('工作区身份无效');
  pageOwner = ownerId; initialized = true;
}

export function workspaceStorageKey(key) {
  // Existing local drafts keep their original keys; signed-in accounts never
  // read those keys or each other's browser backups.
  return pageOwner === 'local' ? key : `workspace.${pageOwner}.${key}`;
}

export function workspaceFetch(path, init = {}) {
  const headers = new Headers(init.headers);
  headers.set('X-Workspace-Owner', pageOwner);
  return fetch(path, {...init, headers, credentials: 'same-origin'});
}
