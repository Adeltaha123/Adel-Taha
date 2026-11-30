// Browsers have no keychain, so lock secrets and the saved account use localStorage, behind the app's PIN. The
// published site's sign-in itself is an HttpOnly cookie that scripts cannot read (web-session.web.ts); only a site
// using an API on another address (development) keeps a token here. The PIN is stored only as a slow hash (pin-hash.web.ts).
const UNLOCKED = 'mypa_unlocked_at', KEEP = 3 * 60 * 1000;
export async function getSecret(key:string) { try { return localStorage.getItem(key); } catch { return null; } }
export async function setSecret(key:string, value:string) { localStorage.setItem(key,value); }
/** A reload within three minutes of using the app stays unlocked, for this tab only. */
export function rememberUnlock() { try { sessionStorage.setItem(UNLOCKED,String(Date.now())); } catch {} }
export function recentlyUnlocked() { try { return Date.now() - Number(sessionStorage.getItem(UNLOCKED)) < KEEP; } catch { return false; } }
/** Locking on purpose ends that grace period, so reloading the page cannot skip the PIN. */
export function forgetUnlock() { try { sessionStorage.removeItem(UNLOCKED); } catch {} }
export async function deleteSecret(key:string) { try { localStorage.removeItem(key); } catch {} }
