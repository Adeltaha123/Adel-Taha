/** Calls `onChange` when another copy of the app on this device saves `key`. A phone runs one copy, so nothing to do. */
export function watchOtherTabs(_key: string, _onChange: (value: string | null) => void): () => void {
  return () => {};
}
/** Only the website has other tabs that can change the signed-in account underneath it. */
export function restartApp() {}
