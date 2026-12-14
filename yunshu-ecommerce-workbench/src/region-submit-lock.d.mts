export function withRegionSubmitLock<T>(key: string, callback: (assertHeld: () => void) => T | Promise<T>, environment?: {
  navigator?: { locks?: Pick<LockManager, 'request'> };
  indexedDB?: IDBFactory;
}): Promise<T>;
