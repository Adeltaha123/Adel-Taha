/** Calls `onChange` when another tab or window of the website (or the installed home-screen app) saves or removes
 * `key` (null when removed). The browser sends this `storage` event only to the other tabs, never to the one that saved. */
export function watchOtherTabs(key: string, onChange: (value: string | null) => void): () => void {
  const listener = (event: StorageEvent) => {
    if (event.storageArea === window.localStorage && event.key === key) onChange(event.newValue);
  };
  window.addEventListener('storage', listener);
  return () => window.removeEventListener('storage', listener);
}
/** Starts the website over, as a reload does. */
export function restartApp() { window.location.reload(); }
