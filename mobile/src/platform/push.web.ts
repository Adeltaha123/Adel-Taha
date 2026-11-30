// Push notifications in the browser (Web Push). The service worker (public/sw.js) shows them, even with the site
// closed. Chrome, Edge and Firefox support it; Safari on iPhone only for a site added to the Home Screen.
export type PushState = 'unsupported' | 'denied' | 'off' | 'on';
export type Device = { kind:'web'; endpoint:string; keys:{ p256dh:string; auth:string } };
const supported = () => typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const bytes = (b64url:string) => Uint8Array.from(atob(b64url.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(b64url.length / 4) * 4, '=')), c => c.charCodeAt(0));
const current = async () => (await navigator.serviceWorker.getRegistration('/'))?.pushManager.getSubscription() ?? null;

export const needsKey = true;
/** Which kind of device this is, for explaining why push may be unavailable. */
export const pushPlatform:'web'|'app' = 'web';
export const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
export async function pushState():Promise<PushState> {
  if (!supported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  try { return await current() ? 'on' : 'off'; } catch { return 'off'; }
}
/** Asks permission and subscribes this browser; null when permission is refused. */
export async function subscribeDevice(publicKey?:string):Promise<Device|null> {
  if (!supported() || !publicKey) return null;
  const registration = await navigator.serviceWorker.register('/sw.js');
  await navigator.serviceWorker.ready;
  if (await Notification.requestPermission() !== 'granted') return null;
  let subscription = await registration.pushManager.getSubscription();
  // A subscription made for another server key (the key changed) is replaced.
  const key = bytes(publicKey);
  const sameKey = (s:PushSubscription) => { const k = s.options.applicationServerKey; return !k || new Uint8Array(k).join() === key.join(); };
  if (subscription && !sameKey(subscription)) { await subscription.unsubscribe(); subscription = null; }
  subscription ??= await registration.pushManager.subscribe({ userVisibleOnly:true, applicationServerKey:key });
  const json = subscription.toJSON();
  return { kind:'web', endpoint:json.endpoint!, keys:{ p256dh:json.keys!.p256dh!, auth:json.keys!.auth! } };
}
/** Unsubscribes this browser; returns what the server knows it by, or null if it was not subscribed. */
export async function unsubscribeDevice():Promise<string|null> {
  if (!supported()) return null;
  const subscription = await current().catch(() => null);
  if (!subscription) return null;
  const endpoint = subscription.endpoint;
  await subscription.unsubscribe().catch(() => {});
  return endpoint;
}
