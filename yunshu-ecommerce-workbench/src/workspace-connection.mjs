export function verifiedWorkspaceOwner(status) {
  for (const value of [status?.workspaceOwnerId, status?.ownerId]) {
    if (typeof value === 'string' && value.trim()) return value;
  }
  return undefined;
}

export function needsWorkspaceConnection(status) {
  return !status?.required && !verifiedWorkspaceOwner(status);
}

export async function connectWorkspace(token, fetchImpl = fetch) {
  if (typeof token !== 'string' || !token.trim()) throw new Error('请输入测试访问码');
  const response = await fetchImpl('/api/session', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: token.trim() }),
  });
  if (response.status === 401 || response.status === 403) throw new Error('访问码无效，请确认后重试');
  if (!response.ok) throw new Error('暂时无法连接工作区，请稍后重试');
  const session = await response.json();
  if (!verifiedWorkspaceOwner(session)) throw new Error('连接未完成，请稍后重试');
  return session;
}
