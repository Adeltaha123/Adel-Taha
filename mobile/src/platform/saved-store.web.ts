/** Saves the app's data under `key` in this site's storage, which every tab of the website shares. Reading what is
 * stored, merging it in (`produce`) and writing happen in one step under a lock all tabs take, so no tab can save in
 * between and have its edit overwritten. Browsers without the Web Locks API do the same step without the lock; it
 * takes well under a millisecond, so two tabs would have to save in that same moment. */
export function writeSaved(key:string, produce:(stored:string|null) => string):Promise<void> {
  const write = () => { window.localStorage.setItem(key, produce(window.localStorage.getItem(key))); };
  const locks = (navigator as unknown as { locks?:{ request(name:string, callback:() => void):Promise<unknown> } }).locks;
  if (!locks?.request) { try { write(); return Promise.resolve(); } catch (error) { return Promise.reject(error); } }
  return locks.request(`${key}:write`, write).then(() => {});
}
