// IndexedDB read/write transactions are serialized across tabs on HTTP as well
// as HTTPS. The keepalive request holds that transaction while a guarded GET
// checks a terminal task; aborting it revokes the write capability immediately.
export async function withRegionSubmitLock(key, callback, environment = globalThis) {
  if (typeof environment.navigator?.locks?.request === 'function') {
    return environment.navigator.locks.request(key, () => callback(() => {}));
  }
  if (typeof environment.indexedDB?.open !== 'function') throw new Error('浏览器无法取得跨窗口安全提交锁，请允许本网站使用本地存储');
  const database = await new Promise((resolve, reject) => {
    let request;
    try { request = environment.indexedDB.open('yunshu-region-submit-locks', 1); }
    catch (error) { reject(error); return; }
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains('locks')) request.result.createObjectStore('locks');
    };
    request.onerror = () => reject(request.error || new Error('无法打开跨窗口提交锁'));
    request.onsuccess = () => resolve(request.result);
  });
  return new Promise((resolve, reject) => {
    let transaction;
    try { transaction = database.transaction('locks', 'readwrite'); }
    catch (error) { database.close(); reject(error); return; }
    let held = false, started = false, done = false, finished = false, result, callbackError;
    const assertHeld = () => { if (!held || finished) throw new Error('跨窗口安全提交锁已中断，未修改提交记录'); };
    const finish = error => {
      if (finished) return;
      finished = true; held = false; database.close();
      if (error || callbackError) reject(error || callbackError); else resolve(result);
    };
    transaction.onabort = () => finish(transaction.error || new Error('跨窗口安全提交锁已中断，请重新打开编辑器'));
    transaction.onerror = () => finish(transaction.error || new Error('跨窗口安全提交锁读取失败'));
    transaction.oncomplete = () => finish(done ? undefined : new Error('跨窗口安全提交锁意外结束，未继续发送'));
    const keepAlive = () => {
      if (finished || done) return;
      let request;
      try { request = transaction.objectStore('locks').get(key); }
      catch (error) { finish(error); return; }
      request.onsuccess = () => {
        if (finished) return;
        if (!started) {
          started = true; held = true;
          try {
            Promise.resolve(callback(assertHeld)).then(value => { result = value; done = true; }, error => { callbackError = error; done = true; });
          } catch (error) { callbackError = error; done = true; }
        }
        keepAlive();
      };
    };
    keepAlive();
  });
}
