/** LAN HTTP exposes getRandomValues even when randomUUID is secure-context only. */
export function installBrowserUuid(cryptoApi = globalThis.crypto) {
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') return cryptoApi;
  if (!cryptoApi || typeof cryptoApi.getRandomValues !== 'function') {
    throw new Error('当前浏览器不支持安全随机数生成，无法创建工作区标识。');
  }
  const getRandomValues = cryptoApi.getRandomValues;
  Object.defineProperty(cryptoApi, 'randomUUID', {
    configurable: true,
    writable: true,
    value: function randomUUID() {
      const bytes = new Uint8Array(16);
      getRandomValues.call(cryptoApi, bytes);
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    },
  });
  return cryptoApi;
}
