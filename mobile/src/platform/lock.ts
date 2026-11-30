import { AppState } from 'react-native';
import { useSyncExternalStore } from 'react';
import { deleteSecret, forgetUnlock, getSecret, recentlyUnlocked, rememberUnlock, setSecret } from './secure';
import { enablePhoneUnlock, phoneUnlockAvailable, verifyPhoneUnlock } from './phone-auth';
import { hashPin, needsRehash, verifyPin } from './pin-hash';

// App lock: a 4-digit PIN kept as a salted hash (pin-hash.ts), plus optional phone unlock
// (Face ID / fingerprint, falling back to the phone's own PIN or passcode).
// The PIN gates the interface; it does not encrypt AsyncStorage.
const PIN = 'mypa_pin', PHONE = 'mypa_phone_unlock', TRIES = 'mypa_pin_tries';
// After MAX_TRIES wrong PINs, each further wrong PIN waits twice as long as the last (30 s, 1 min, 2 min …, at most
// 15 min). The count is saved, so closing or reloading the app does not start the guessing over.
const RELOCK_AFTER = 3 * 60 * 1000, MAX_TRIES = 5, COOLDOWN = 30 * 1000, MAX_WAIT = 15 * 60 * 1000;
const waitAfter = (wrong:number) => wrong < MAX_TRIES ? 0 : Math.min(COOLDOWN * 2 ** (wrong - MAX_TRIES), MAX_WAIT);
type Mode = 'loading'|'setup'|'locked'|'open';
let state = { mode:'loading' as Mode, phoneUnlock:false, phoneAvailable:false, waitUntil:0 };
const listeners = new Set<() => void>();
function patch(value:Partial<typeof state>) { state = { ...state, ...value }; listeners.forEach(fn => fn()); }
export const useLock = () => useSyncExternalStore(fn => { listeners.add(fn); return () => { listeners.delete(fn); }; }, () => state);

let tries = 0, hiddenAt = 0, prompting = false, phoneToken = '';
function open() { if (tries) void deleteSecret(TRIES); tries = 0; rememberUnlock(); patch({ mode:'open', waitUntil:0 }); }

export async function initializeLock() {
  const [saved,phone,phoneAvailable,counted] = await Promise.all([getSecret(PIN),getSecret(PHONE),phoneUnlockAvailable(),getSecret(TRIES).catch(() => null)]);
  phoneToken = phone && phone !== '0' ? phone : '';
  try { const kept = JSON.parse(counted ?? 'null') as { count?:number; waitUntil?:number } | null; tries = Number(kept?.count) || 0; patch({ waitUntil:Number(kept?.waitUntil) || 0 }); } catch {}
  // A reload just after using the app stays open (web), but not while wrong PINs are making the keypad wait.
  patch({ mode:!saved ? 'setup' : recentlyUnlocked() && state.waitUntil <= Date.now() ? 'open' : 'locked', phoneUnlock:!!phoneToken && phoneAvailable, phoneAvailable });
  AppState.addEventListener('change',value => {
    if (value !== 'active') { if (state.mode === 'open' && !prompting) { hiddenAt = Date.now(); rememberUnlock(); } return; }
    if (hiddenAt && Date.now() - hiddenAt > RELOCK_AFTER) lockNow();
    hiddenAt = 0;
  });
}
export async function setPin(pin:string) {
  await setSecret(PIN,await hashPin(pin));
  open();
}
/** Checks a PIN. From the fifth wrong try the keypad waits, longer each time (see waitAfter). */
export async function checkPin(pin:string): Promise<'ok'|'wrong'|'wait'> {
  if (Date.now() < state.waitUntil) return 'wait';
  const saved = await getSecret(PIN) ?? '';
  if (saved && await verifyPin(pin,saved)) {
    // An older, quicker hash is replaced; if it cannot be saved now (storage full), the right PIN still opens the app.
    if (needsRehash(saved)) { try { await setSecret(PIN,await hashPin(pin)); } catch {} }
    open(); return 'ok';
  }
  const wait = waitAfter(++tries), waitUntil = wait ? Date.now() + wait : 0;
  await setSecret(TRIES,JSON.stringify({ count:tries, waitUntil })).catch(() => {});
  if (!wait) return 'wrong';
  patch({ waitUntil }); return 'wait';
}
/** Runs one phone prompt at a time; the prompt itself backgrounds the app, which must not count as leaving it. */
async function prompt<T>(fn:() => Promise<T>, fallback:T) {
  if (prompting) return fallback;
  prompting = true;
  try { return await fn(); } finally { prompting = false; }
}
export async function unlockWithPhone(reason:string, cancelLabel:string) {
  if (!state.phoneUnlock) return false;
  const ok = await prompt(() => verifyPhoneUnlock(phoneToken,reason,cancelLabel),false);
  if (ok) open();
  return ok;
}
/** Turning phone unlock on needs one successful prompt first, so it is never saved for a device that can't complete it. */
export async function setPhoneUnlock(on:boolean, reason:string, cancelLabel:string) {
  const token = on ? await prompt(() => enablePhoneUnlock(reason,cancelLabel),null) : '0';
  if (!token) return false;
  await setSecret(PHONE,token);
  phoneToken = on ? token : '';
  patch({ phoneUnlock:on }); return true;
}
/** Locks at once. On the website this also ends the short unlock that survives a reload, so reloading needs the PIN. */
export function lockNow() { forgetUnlock(); if (state.mode === 'open') patch({ mode:'locked' }); }
export const changePin = () => patch({ mode:'setup' });
