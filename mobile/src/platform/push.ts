import Constants from 'expo-constants';
import { deleteSecret, getSecret, setSecret } from './secure';

// Push notifications on phones, through Expo's push service. They need the app's Expo project (`npx eas init`, which
// adds extra.eas.projectId) and a development or store build: Expo Go on Android cannot receive push. Until then this
// reports 'unsupported' and the phone keeps its local reminders and morning briefing.
export type PushState = 'unsupported' | 'denied' | 'off' | 'on';
export type Device = { kind:'expo'; token:string };
const TOKEN = 'mypa_push_token';
const projectId = () => (Constants.expoConfig?.extra as { eas?:{ projectId?:string } } | undefined)?.eas?.projectId ?? (Constants as unknown as { easConfig?:{ projectId?:string } }).easConfig?.projectId;

export const needsKey = false;
/** Which kind of device this is, for explaining why push may be unavailable. */
export const pushPlatform:'web'|'app' = 'app';
export const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
export async function pushState():Promise<PushState> {
  if (!projectId()) return 'unsupported';
  const n = await import('expo-notifications');
  if ((await n.getPermissionsAsync()).status === 'denied') return 'denied';
  return await getSecret(TOKEN) ? 'on' : 'off';
}
/** Asks permission and gets this phone's Expo push token; null when permission is refused or push is unavailable. */
export async function subscribeDevice(_publicKey?:string):Promise<Device|null> {
  const id = projectId();
  if (!id) return null;
  const n = await import('expo-notifications');
  if (!(await n.requestPermissionsAsync()).granted) return null;
  const token = (await n.getExpoPushTokenAsync({ projectId:id })).data;
  await setSecret(TOKEN, token);
  return { kind:'expo', token };
}
export async function unsubscribeDevice():Promise<string|null> {
  const token = await getSecret(TOKEN);
  if (token) await deleteSecret(TOKEN);
  return token;
}
