/** Exchange an operator-issued one-use capability for a server identity cookie. */
export async function loginLocalTest(code, fetchImpl = fetch) {
  if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(code)) throw new Error('请输入完整的一次性本地测试登录码');
  const response = await fetchImpl('/api/auth/local-test/login', {
    method: 'POST', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
  });
  if (!response.ok) {
    if (response.status === 401) throw new Error('登录码无效、已过期或已使用，请联系管理员提供新码');
    if (response.status === 403) throw new Error('请在本机测试页面使用此登录码');
    throw new Error('暂时无法完成测试登录，请稍后重试');
  }
  const result = await response.json();
  if (result?.authenticated !== true || typeof result.ownerId !== 'string' || !result.ownerId) throw new Error('登录结果无法确认，请重新加载页面检查');
  return result;
}
