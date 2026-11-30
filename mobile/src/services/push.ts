import { api, setPushState } from '../data/store';
import { needsKey, pushState, subscribeDevice, timeZone, unsubscribeDevice, type PushState } from '../platform/push';

// Push notifications for the signed-in account (server/push.ts): this device subscribes, and the server then tells
// it about tasks assigned to the person, tasks they assigned being done, new team members, and the morning briefing.

/** Reads this device's state into the store; a device that is subscribed tells the server again (its language and
 * time zone may have changed, and the server forgets devices the push service reports as gone). */
export async function refreshPush(language:'en'|'ar', signedIn:boolean):Promise<PushState> {
  const state = await pushState().catch(() => 'unsupported' as const);
  setPushState(state);
  if (state === 'on' && signedIn) void subscribe(language).catch(() => {});
  return state;
}
async function subscribe(language:'en'|'ar') {
  const key = needsKey ? (await api<{ key:string }>('/push/key')).key : undefined;
  const device = await subscribeDevice(key);
  if (!device) return false;
  await api('/push/subscribe', { ...device, language, tz:timeZone() });
  return true;
}
/** Turns push on for this device; resolves with the new state ('denied' when permission was refused). */
export async function enablePush(language:'en'|'ar'):Promise<PushState> {
  const ok = await subscribe(language);
  const state = ok ? 'on' : await pushState().then(s => s === 'off' ? 'denied' : s).catch(() => 'unsupported' as const);
  setPushState(state);
  return state;
}
/** Turns push off for this device, here and on the server (also before signing out). */
export async function disablePush() {
  const endpoint = await unsubscribeDevice().catch(() => null);
  if (endpoint) await api('/push/unsubscribe', { endpoint }).catch(() => {});
  setPushState(await pushState().catch(() => 'unsupported' as const));
}
export const sendTestPush = () => api<{ sent:number; failed:number }>('/push/test', {});
