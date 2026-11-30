import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import Constants from 'expo-constants';
import * as Linking from 'expo-linking';
import * as WebBrowser from 'expo-web-browser';
import { useSyncExternalStore } from 'react';
import type { Member, User, Workspace, SyncResult } from '../../../shared/api';
import type { PlanInfo, Role } from '../../../shared/plans';
import { mergeRecords, mutationsFor, type Records } from '../../../shared/sync';
import { mergeSaved, validSaved, type Saved, type Scope, type Theme } from './merge-saved';
import { writeSaved } from '../platform/saved-store';
import { backupName, makeBackup, readBackup, restoreBackup } from '../../../shared/backup';
import { randomUUID } from 'expo-crypto';
import { cleanAssistantName } from '../../../shared/assistant';
import { reminderTasks } from '../../../shared/checkins';
import { completeTask } from '../../../shared/recurrence';
import { DEFAULT_BRIEFING, briefingSettings, type BriefingSettings } from '../../../shared/briefing';
import type { Task } from '../../../shared/domain';
import { deleteSecret, getSecret, setSecret } from '../platform/secure';
import { restartApp, watchOtherTabs } from '../platform/tabs';
import { cookieSessionFor } from '../platform/web-session';
/** token: the bearer token (phones). The website keeps its sign-in in an HttpOnly cookie instead and stores no token. */
type Session = { token?:string; user:User };
const empty = (): Scope => ({ records:{}, baseline:{}, conflicts:[] });
let saved: Saved = { scopes:{ guest:empty() }, language:'ar', focusEnd:null };
let state = { ready:false, scope:'guest', records:{} as Records, conflicts:[] as string[], session:null as Session|null,
  workspaces:[] as Workspace[], members:[] as Member[], plan:null as PlanInfo|null, busy:false, status:'', error:'', language:'ar' as 'en'|'ar', focusEnd:null as number|null, undo:false, theme:'system' as Theme, assistantName:'', askName:false, briefing:DEFAULT_BRIEFING as BriefingSettings,
  /** Push notifications on this device (services/push.ts): 'unknown' until checked. */
  push:'unknown' as 'unknown'|'unsupported'|'denied'|'off'|'on',
  /** Whether the server can send account emails (verification, password reset); false until known. */
  recovery:false,
  /** A recovery code to show once (after registering, creating a new one, or using one); '' when none. */
  recoveryCode:'' };
export const setPushState = (push:typeof state.push) => patch({ push });
const listeners = new Set<() => void>();
function patch(value: Partial<typeof state>) { if(Object.entries(value).every(([key,v])=>Object.is(state[key as keyof typeof state],v)))return; state = { ...state, ...value }; listeners.forEach(fn => fn()); }
export const useStore = () => useSyncExternalStore(fn => { listeners.add(fn); return () => { listeners.delete(fn); }; }, () => state);
let writes = Promise.resolve();
let undo: { scope:string; before:Records; after:Records } | null = null;
const SAVED = 'mypa_expo_v1';
/** What this tab last read from or wrote to storage: the common starting point when merging another tab's save. */
let storedRaw:string|null = null;
function persist() {
  // Until saved data has loaded, `saved` is the empty default: writing it would erase everything on this device
  // (for example a theme tap on the loading screen after storage could not be read).
  if (!state.ready) return;
  let value = '';
  writes = writes.catch(() => {}).then(() => writeSaved(SAVED, stored => {
    // Another tab of the website saved since this one last did: merge its changes in rather than overwrite them.
    if (stored !== null && stored !== storedRaw) takeOtherTab(stored);
    return (value = JSON.stringify(saved));
  })).then(() => { storedRaw = value; });
  void writes.catch(() => patch({ error:'Could not save on this device. Free storage and try again.' }));
}
function scopeData() { return saved.scopes[state.scope] ?? (saved.scopes[state.scope] = empty()); }
function setRecords(records:Records) { scopeData().records = records; patch({ records }); persist(); }
let syncTimer:ReturnType<typeof setTimeout>|undefined;
function queueSync() { clearTimeout(syncTimer); syncTimer = setTimeout(() => { if (state.busy) queueSync(); else void sync().catch(() => {}); },1000); }
export function change(records: Records) { undo = { scope:state.scope, before:state.records, after:records }; setRecords(records); patch({ undo:true,status:state.scope === 'guest' ? (state.language === 'ar' ? 'محفوظ على الجهاز' : 'Saved on this device') : (state.language === 'ar' ? 'جارٍ الحفظ…' : 'Saving…') }); queueSync(); }
export function put<T extends { id:string }>(record:T) { change({ ...state.records, [record.id]:record as Record<string,unknown> }); }
/** Tasks to remind about, from every workspace of the signed-in account (see shared/checkins reminderTasks). */
export function reminderItems() {
  return reminderTasks(saved.scopes, state.session?.user.id ?? null, state.workspaces.map(w => w.id));
}
/** Whether a workspace's data belongs to whoever is using the app now (a notification may be from an earlier sign-in). */
const ownScope = (scope:string) => state.session ? scope.startsWith(`${state.session.user.id}:`) : scope === 'guest';
/** The task itself plus any new tasks (the next of a repeating one, never replacing a task that already exists). */
function withTasks(records:Records, id:string, tasks:Task[]) {
  const out = { ...records };
  for (const task of tasks) if (task.id === id || !out[task.id]) out[task.id] = task as unknown as Record<string,unknown>;
  return out;
}
/** Marks a task done; a repeating one also gets its next occurrence, in one change so a single Undo takes both back. */
export function complete(task:Task) {
  const { done, next } = completeTask(task);
  change(withTasks(state.records, task.id, next ? [done, next] : [done]));
}
/** Changes one task in any of the current account's workspaces, as answering a notification does; `update` may also
 * return new tasks to add (the next of a repeating task). A workspace that is not on screen is saved on the device
 * and synced when it is next opened. Returns false if nothing changed. */
export function updateTaskIn(scope:string, id:string, update:(task:Task) => Task | Task[] | null) {
  if (!state.ready || !ownScope(scope)) return false;
  const records = scope === state.scope ? state.records : saved.scopes[scope]?.records;
  const task = records?.[id] as unknown as Task | undefined;
  const result = task?.kind === 'task' ? update(task) : null;
  if (!result) return false;
  const tasks = Array.isArray(result) ? result : [result];
  if (scope === state.scope) change(withTasks(state.records, id, tasks));
  else { saved.scopes[scope]!.records = withTasks(saved.scopes[scope]!.records, id, tasks); persist(); }
  return true;
}
export function remove(id:string) { const records = { ...state.records }; delete records[id]; change(records); }
/** An item of the workspace on screen as it is now (not as of the last render). */
export const currentRecord = (id:string) => state.records[id];
/** The server ID of the workspace on screen; null for data kept on the device without an account. */
export const workspaceId = () => state.scope === 'guest' ? null : state.scope.split(':')[1] ?? null;
/** Deletes a task together with its comments, in one change, so one Undo brings both back. */
export function removeTask(id:string) {
  const records = { ...state.records }; delete records[id];
  for (const [key, record] of Object.entries(records)) if (record.kind === 'comment' && record.taskId === id) delete records[key];
  change(records);
}
/** A comment on a task, in the name of whoever is signed in (the server checks it is them). */
export function addComment(taskId:string, text:string) {
  const user = state.session?.user, body = text.trim().slice(0, 2000);
  if (!body) return;
  put({ id:randomUUID(), kind:'comment', taskId, text:body, by:user?.id ?? 'device', name:(user?.name ?? '').slice(0, 80), created:Date.now() });
}
/** Restores a backup file into the workspace on screen: adds what is missing, replaces only with newer copies. */
export function restoreFromBackup(text:string) {
  const backup = readBackup(text, ar()), members = new Set(state.members.map(m => m.id)), user = state.session?.user;
  const items = backup.items.map(item => {
    const copy = { ...item };
    if (copy.assigneeId && !members.has(String(copy.assigneeId))) delete copy.assigneeId; // Not in this team.
    if (copy.kind === 'comment' && !state.records[String(copy.id)] && user) { copy.by = user.id; copy.name = user.name.slice(0, 80); }
    return copy;
  });
  const result = restoreBackup(state.records, { ...backup, items });
  if (result.added || result.updated) change(result.records);
  return { added:result.added, updated:result.updated };
}
export const backupFile = () => ({ name:backupName(), text:JSON.stringify(makeBackup(state.records, state.scope === 'guest' ? 'device' : state.workspaces.find(w => state.scope.endsWith(`:${w.id}`))?.name ?? ''), null, 1) });
export function undoChange() {
  if (!undo || undo.scope !== state.scope || JSON.stringify(state.records) !== JSON.stringify(undo.after)) { undo = null; patch({ undo:false }); return; }
  setRecords(undo.before); undo = null; patch({ undo:false }); queueSync();
}
// Signed-in preferences also live on the server, so a new phone starts with the same language and theme.
type Preferences = { language?:'en'|'ar'; theme?:Theme; assistantName?:string; briefing?:BriefingSettings };
/** The morning briefing: on or off, and the time (shared/briefing.ts). Saved with the account when signed in. */
export function setBriefing(value:BriefingSettings) { if (!state.ready) return; const briefing = briefingSettings(value); saved.briefing = briefing; patch({ briefing }); persist(); savePreferences({ briefing }); }
function savePreferences(value:Preferences) { if (state.session) void api('/preferences',value).catch(() => {}); }
export function setLanguage(language:'en'|'ar') { if (!state.ready) return; saved.language = language; patch({ language }); persist(); savePreferences({ language }); }
export function setTheme(theme:Theme) { if (!state.ready) return; saved.theme = theme; patch({ theme }); persist(); savePreferences({ theme }); }
/** The personal assistant's name the user picked ("My PA Sara"); an invalid or empty name is ignored. */
export function setAssistantName(value:string) {
  const assistantName = cleanAssistantName(value); if (!assistantName) return false;
  saved.assistantName = assistantName; patch({ assistantName,askName:false }); persist(); savePreferences({ assistantName }); return true;
}
export const skipAssistantName = () => patch({ askName:false });
async function loadPreferences() {
  const remote = await api<Preferences>('/preferences').catch(() => ({} as Preferences));
  if (remote.language) { saved.language = remote.language; patch({ language:remote.language }); }
  if (remote.theme) { saved.theme = remote.theme; patch({ theme:remote.theme }); }
  if (remote.briefing) { const briefing = briefingSettings(remote.briefing); saved.briefing = briefing; patch({ briefing }); }
  if (remote.assistantName) { saved.assistantName = remote.assistantName; patch({ assistantName:remote.assistantName }); }
  else if (state.assistantName) savePreferences({ assistantName:state.assistantName });
  if (remote.language || remote.theme || remote.briefing) persist(); else savePreferences({ language:state.language, theme:state.theme, briefing:state.briefing });
}
export function setFocus(focusEnd:number|null) { saved.focusEnd = focusEnd; patch({ focusEnd }); persist(); }
export const clearError = () => patch({ error:'' });
export const reportError = (error:unknown) => patch({ error:error instanceof Error ? error.message : String(error) });
// Every tab of the website keeps all data in memory and saves all of it on each change. When another tab saves (the
// storage event, or found when this tab saves next), its changes are merged in per item (data/merge-saved.ts), so
// neither tab's edits are lost. `generation` tells a sync that was running meanwhile that its view is stale (see sync()).
let generation = 0;
function takeOtherTab(raw:string) {
  let incoming:unknown, base:unknown = null;
  try { incoming = JSON.parse(raw); } catch { return; }
  if (!validSaved(incoming)) return;
  try { base = storedRaw ? JSON.parse(storedRaw) : null; } catch { /* No common base: this tab's items win. */ }
  saved = mergeSaved(validSaved(base) ? base : null, saved, incoming, state.scope);
  storedRaw = raw; generation++;
  const data = saved.scopes[state.scope] ?? (saved.scopes[state.scope] = empty());
  // Undo stays only while the records on screen are still the ones it would undo.
  if (data.records !== state.records) undo = null;
  patch({ records:data.records, conflicts:data.conflicts, language:saved.language, focusEnd:saved.focusEnd, theme:saved.theme ?? 'system', assistantName:saved.assistantName ?? state.assistantName, briefing:briefingSettings(saved.briefing), undo:!!undo });
}
function adoptFromOtherTab(raw:string|null) {
  if (raw && raw !== storedRaw) takeOtherTab(raw);
}
export async function initialize() {
  try {
    const raw = await AsyncStorage.getItem(SAVED);
    if (raw) {
      const parsed:unknown = JSON.parse(raw);
      if (!validSaved(parsed)) throw new Error('Stored data could not be read. Do not clear app storage; restore a backup first.');
      saved = parsed; storedRaw = raw;
    }
    const token = await getSecret('mypa_session'); // Kept until sign-out, so the app signs in once per device.
    patch({ ready:true, records:saved.scopes.guest!.records, language:saved.language, focusEnd:saved.focusEnd, theme:saved.theme ?? 'system', assistantName:saved.assistantName ?? '', briefing:briefingSettings(saved.briefing), session:token ? JSON.parse(token) : null });
    watchOtherTabs(SAVED, adoptFromOtherTab);
    // On the website every tab shares one sign-in cookie: when another tab signs out or signs in as someone else,
    // this tab starts over rather than acting as the wrong account.
    watchOtherTabs('mypa_session', raw => { let next:Session|null = null; try { next = JSON.parse(raw ?? 'null'); } catch {} if (next?.user?.id !== state.session?.user.id) restartApp(); });
    if (await getSecret(LOGOUT_PENDING)) void finishPendingLogout();
    if (state.session?.token) await moveSessionToCookie();
    if (state.session) {
      if (saved.activeScope?.startsWith(`${state.session.user.id}:`) && saved.scopes[saved.activeScope]) patch({scope:saved.activeScope,records:saved.scopes[saved.activeScope]!.records,conflicts:saved.scopes[saved.activeScope]!.conflicts});
      try { await refresh(); const target = state.workspaces.find(w => state.scope.endsWith(`:${w.id}`)) ?? state.workspaces.find(w => w.personal); if (target) await selectWorkspace(target.id); } catch (e) { reportError(e); }
    }
  } catch (e) { reportError(e); }
}
// An explicit EXPO_PUBLIC_API_URL wins. In development without one (or with "auto"), use the computer
// serving the Metro bundle on API port 3001, so a changed Wi-Fi address doesn't break the phone.
function apiOrigin() {
  const configured = (process.env.EXPO_PUBLIC_API_URL ?? '').trim().replace(/\/$/, '');
  if (configured && configured !== 'auto') return configured;
  const host = (Constants.expoConfig?.hostUri ?? '').split(':')[0] ?? '';
  if (__DEV__ && /^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return `http://${host}:3001`;
  if (__DEV__ && Platform.OS === 'web') return 'http://localhost:3001';
  return '';
}
const fixedOrigin = apiOrigin();
export let origin = fixedOrigin;
// Without a fixed address (the published website), use the server address saved with npm run server:address,
// so moving the API needs no new website build. It is looked up again after a failed request.
const SERVER_ADDRESS = 'https://raw.githubusercontent.com/Adeltaha123/Adel-Taha/server-address/server.json';
let lookup:Promise<string>|null = null;
async function currentOrigin() {
  if (fixedOrigin) return fixedOrigin;
  lookup ??= fetch(`${SERVER_ADDRESS}?t=${Date.now()}`, { cache:'no-store' })
    .then(response => response.ok ? response.json() as Promise<{ api?:string|null }> : {})
    .then((value:{ api?:string|null }) => (origin = (value.api ?? '').replace(/\/$/, '')))
    .catch(() => '');
  const found = await lookup;
  if (!found) lookup = null;
  return found;
}
const ar = () => state.language === 'ar';
const offline = () => new Error(ar() ? 'تعذّر الوصول إلى خادم My PA. تأكد من اتصالك بالإنترنت وحاول مرة أخرى، أو تابع دون حساب.' : "Can't reach the My PA server. Check your internet connection and try again, or continue offline.");
type Send = (url:string, headers:Record<string,string>, signal:AbortSignal) => Promise<{ status:number; text:string }>;
/** One API call: finds the server, adds the session, enforces the timeout, and turns failures into readable errors. */
async function call<T>(path:string, send:Send, timeout:number, signal?:AbortSignal):Promise<T> {
  const origin = await currentOrigin();
  if (!origin) throw offline();
  const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), timeout);
  const abort=()=>controller.abort();signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)controller.abort();
  try {
    let response:{ status:number; text:string };
    try {
      const headers:Record<string,string> = {};
      if (state.session?.token) headers.Authorization = `Bearer ${state.session.token}`;
      // Lets the server use the website's session cookie: while signed in, and to sign in or out. Signed out, other
      // requests must not ride on a cookie a failed (offline) sign-out may have left behind.
      if (cookieSessionFor(origin) && (state.session || path.startsWith('/auth/'))) headers['X-MyPA-Client'] = 'web-cookie';
      response = await send(`${origin}/api${path}`, headers, controller.signal);
    } catch (e) {
      if (signal?.aborted) throw e;
      if (!fixedOrigin) { lookup = null; throw offline(); }
      const host = origin.replace(/^https?:\/\//, '');
      throw new Error(ar() ? `تعذّر الوصول إلى خادم My PA (${host}). تأكد من اتصالك بالإنترنت وحاول مرة أخرى.` : `Can't reach the My PA server (${host}). Check your internet connection and try again.`);
    }
    let result:{ error?:string; code?:string };
    try { result = JSON.parse(response.text); } catch { result = { error:'API returned an invalid response.' }; }
    if (response.status === 401 && state.session && path !== '/auth/logout') await forgetSession();
    // `status` marks an answer from the server, so callers can tell it apart from being offline.
    if (response.status < 200 || response.status >= 300) throw Object.assign(new Error(planMessage(result.code) ?? result.error ?? `Request failed (${response.status})`), { status:response.status });
    return result as T;
  } finally { clearTimeout(timer);signal?.removeEventListener('abort',abort); }
}
export function api<T>(path:string, body?:unknown, timeout=15000, signal?:AbortSignal):Promise<T> {
  return call<T>(path, async (url, headers, abort) => {
    const response = await fetch(url, { method:body === undefined ? 'GET' : 'POST', signal:abort, headers:{ 'Content-Type':'application/json', ...headers }, ...(body === undefined ? {} : { body:JSON.stringify(body) }) });
    return { status:response.status, text:await response.text() };
  }, timeout, signal);
}
/** Sends a recording as the raw request body (cheaper for the server than base64 inside JSON). */
export function apiUpload<T>(path:string, upload:(url:string, headers:Record<string,string>, signal:AbortSignal) => Promise<{ status:number; text:string }>, timeout:number, signal?:AbortSignal):Promise<T> {
  return call<T>(path, upload, timeout, signal);
}
/** A website session saved as a token (before cookies) is handed to the server once to become the HttpOnly cookie,
 * then the token is deleted from browser storage. If it cannot happen now (offline), it is tried on the next start. */
async function moveSessionToCookie() {
  try {
    if (!cookieSessionFor(await currentOrigin())) return;
    await api('/auth/cookie', {});
    const session = { user:state.session!.user };
    await setSecret('mypa_session', JSON.stringify(session)); patch({ session });
  } catch { /* Keeps working with the token meanwhile. */ }
}
/** A sign-out that could not reach the server (offline) is finished at the next start, so the website's cookie and
 * the server session do not outlive it. A new sign-in since then cancels it (see acceptSession). */
const LOGOUT_PENDING = 'mypa_logout_pending';
async function finishPendingLogout() {
  if (state.session) { await deleteSecret(LOGOUT_PENDING); return; }
  try { await api('/auth/logout', {}); await deleteSecret(LOGOUT_PENDING); } catch { /* Tried again next start. */ }
}
export async function acceptSession(session:Session) {
  await deleteSecret(LOGOUT_PENDING);
  await setSecret('mypa_session',JSON.stringify(session));
  patch({session});await refresh();
}
export async function finishSignIn() { await loadPreferences(); const personal=state.workspaces.find(w=>w.personal);if(personal)await selectWorkspace(personal.id); }
export type SocialProvider = 'google'|'apple'|'facebook';
/* The browser signs in with the provider on the server; the server redirects back here with a one-time
   hand-off, and only this app (which holds the poll token) can exchange it for a session. */
export async function socialSignIn(provider:SocialProvider, link=false):Promise<'signed-in'|'linked'|'cancelled'> {
  if (state.busy) return 'cancelled';
  patch({ busy:true });
  let outcome:'signed-in'|'linked'|'cancelled' = 'cancelled';
  try {
    const flow = await api<{ flowId:string; pollToken:string; authorizeUrl:string; returnUrl:string }>('/auth/oauth/start',{ provider,link,returnUrl:Linking.createURL('auth') });
    const result = await WebBrowser.openAuthSessionAsync(flow.authorizeUrl,flow.returnUrl);
    if (result.type !== 'success') return outcome;
    const handoff = Linking.parse(result.url).queryParams?.handoff;
    if (typeof handoff !== 'string') throw new Error(ar() ? 'لم يكتمل تسجيل الدخول. حاول مرة أخرى.' : 'Sign-in did not finish. Please try again.');
    const done = await api<{ status:string; session?:Session }>('/auth/oauth/poll',{ flowId:flow.flowId,pollToken:flow.pollToken,handoff });
    if (done.status === 'linked') outcome = 'linked';
    else if (done.status === 'complete' && done.session) { await acceptSession(done.session); outcome = 'signed-in'; }
    else throw new Error(ar() ? 'لم يكتمل تسجيل الدخول. حاول مرة أخرى.' : 'Sign-in did not finish. Please try again.');
  } finally { patch({ busy:false }); }
  if (outcome === 'signed-in') { await finishSignIn(); if (!state.assistantName) patch({ askName:true }); } // Social sign-up skips the form, so ask for the name once.
  return outcome;
}
export const providers = () => api<Record<SocialProvider,{ enabled:boolean }>>('/auth/providers');
export async function refresh() { const workspaces = await api<Workspace[]>('/workspaces'); patch({ workspaces }); void loadPlan(); }
/** The account's plan and this month's AI use; refreshed after sign-in, on the Account screen, and after AI requests. */
export async function loadPlan() { if (state.session) patch({ plan:await api<PlanInfo>('/plan').catch(() => state.plan) }); }
/** Applies a promo code to this account; the discounted price then shows on the plans. */
export async function redeemPromo(code:string) { patch({ plan:await api<PlanInfo>('/plan/promo',{ code }) }); }
function planMessage(code:unknown) {
  const ar = state.language === 'ar';
  if (code === 'ai_limit') { void loadPlan(); return ar ? 'استخدمت كل طلبات الذكاء الاصطناعي والصوت المجانية لهذا الشهر. اشترك في الباقة الشخصية لاستخدام غير محدود.' : "You have used this month's free AI and voice requests. Subscribe to Personal for unlimited use."; }
  if (code === 'team_plan') return ar ? 'الفرق تحتاج باقة الفريق لصاحب الفريق.' : 'Teams need the Team plan for the team owner.';
  if (code === 'team_full') return ar ? 'الفريق وصل للحد الأقصى (١٠ أعضاء).' : 'This team has reached the 10-member limit.';
  if (code === 'plan_seats') return ar ? 'باقة الفريق دي بتغطي ١٠ أشخاص بحد أقصى في كل فرق صاحبها، وده العدد اتكمّل.' : "This Team plan already covers its 10 people across the owner's teams.";
  if (code === 'login_locked') return ar ? 'محاولات كتير بكلمة سر غلط للحساب ده. استنى ربع ساعة وحاول تاني.' : 'Too many wrong passwords for this account. Wait 15 minutes and try again.';
  if (code === 'rate_limited') return ar ? 'طلبات كتير في وقت قصير. استنى دقيقة وحاول تاني.' : 'Too many requests. Please wait a minute and try again.';
  if (code === 'promo_invalid') return ar ? 'كود الخصم غير صحيح أو انتهت صلاحيته.' : 'This promo code is not valid or has expired.';
  if (code === 'promo_used_up') return ar ? 'كود الخصم استُخدم بالكامل.' : 'This promo code has been fully used.';
  return null;
}
/** This user's role in the current workspace; the personal workspace is always the owner's. */
export function myRole():Role { return state.members.find(m => m.id === state.session?.user.id)?.role ?? 'owner'; }
const currentWorkspace = () => state.scope.split(':')[1]!;
export async function invite(role:Exclude<Role,'owner'>) { return (await api<{ code:string }>(`/workspaces/${currentWorkspace()}/invitations`,{ role })).code; }
async function reloadMembers() { patch({ members:await api<Member[]>(`/workspaces/${currentWorkspace()}/members`) }); }
export async function setMemberRole(userId:string, role:Exclude<Role,'owner'>) { await api(`/workspaces/${currentWorkspace()}/members/${userId}/role`,{ role }); await reloadMembers(); }
export async function removeMember(userId:string) { await api(`/workspaces/${currentWorkspace()}/members/${userId}/remove`,{}); await reloadMembers(); }
/** Leaves the current team and returns to the personal workspace; the team keeps its tasks. */
export async function leaveTeam() {
  await api(`/workspaces/${currentWorkspace()}/members/${state.session!.user.id}/remove`,{});
  delete saved.scopes[state.scope]; persist(); await refresh();
  const personal = state.workspaces.find(w => w.personal); if (personal) await selectWorkspace(personal.id);
}
export async function authenticate(mode:'login'|'register', email:string, password:string, name:string, assistantName='') {
  if (state.busy) return;
  patch({ busy:true });
  try {
    const { recoveryCode, ...session } = await api<Session & { recoveryCode?:string }>(`/auth/${mode}`, { email,password,name,...(mode === 'register' ? { language:state.language } : {}) });
    await acceptSession(session);
    if (recoveryCode) patch({ recoveryCode }); // A new account's recovery code, shown once to save.
    if (assistantName) setAssistantName(assistantName);
  } finally { patch({ busy:false }); }
  await finishSignIn();
}
// Email verification and "forgot password" (server/recovery.ts). `recovery` says whether the server can send emails.
export async function checkRecovery() { try { patch({ recovery:(await api<{ enabled:boolean }>('/auth/recovery')).enabled }); } catch { /* Offline: leave as is. */ } }
export const forgotPassword = (email:string) => api('/auth/forgot', { email:email.trim(), language:state.language });
/** Sets the new password from an emailed link, and signs in with it. */
export async function resetPassword(token:string, password:string) {
  const session = await api<Session>('/auth/reset', { token, password });
  await acceptSession(session); await finishSignIn();
}
/** "Forgot password?" with the recovery code: sets the new password, signs in, and shows the replacement code. */
export async function recoverWithCode(email:string, code:string, password:string) {
  const { recoveryCode, ...session } = await api<Session & { recoveryCode:string }>('/auth/recover', { email:email.trim(), code, password });
  await acceptSession(session); patch({ recoveryCode }); await finishSignIn();
}
/** A new recovery code for the signed-in account (the previous one stops working), shown once to save. */
export async function createRecoveryCode() {
  const { recoveryCode } = await api<{ recoveryCode:string }>('/auth/recovery-code', {});
  if (state.session) { const session = { ...state.session, user:{ ...state.session.user, hasRecovery:true } }; await setSecret('mypa_session', JSON.stringify(session)); patch({ session }); }
  patch({ recoveryCode });
}
export const dismissRecoveryCode = () => patch({ recoveryCode:'' });
export const resendVerification = () => api<{ sent:boolean; verified:boolean }>('/auth/verify/send', { language:state.language });
/** The signed-in account as the server has it now (after verifying by email, for example). */
export async function refreshMe() {
  if (!state.session) return;
  const user = await api<User>('/auth/me');
  const session = { ...state.session, user };
  await setSecret('mypa_session', JSON.stringify(session)); patch({ session });
}
/** Whether deleting the account needs its password (false: an account made with Google/Apple/Meta confirms by email). */
export const deletionCheck = () => api<{ needsPassword:boolean }>('/auth/delete');
/** Deletes the account on the server, then its synced copies on this device. Device-only data (made without an
 * account) stays, as after signing out. */
export async function deleteAccount(confirm:{ password?:string; email?:string }) {
  const id = state.session?.user.id;
  if (!id || state.busy) return;
  patch({ busy:true });
  try {
    await api('/auth/delete', confirm);
    for (const key of Object.keys(saved.scopes)) if (key.startsWith(`${id}:`)) delete saved.scopes[key];
    if (saved.activeScope?.startsWith(`${id}:`)) delete saved.activeScope;
    await forgetSession();
  } finally { patch({ busy:false }); }
}
export async function selectWorkspace(id:string) {
  if (state.busy || !state.session || !state.workspaces.some(w => w.id === id)) return;
  patch({ busy:true });
  try {
    const members = await api<Member[]>(`/workspaces/${id}/members`);
    const scope = `${state.session.user.id}:${id}`;
    const data = saved.scopes[scope] ?? (saved.scopes[scope] = empty());
    saved.activeScope = scope; undo = null; patch({ scope, records:data.records, conflicts:data.conflicts, members, undo:false }); persist();
  } finally { patch({ busy:false }); }
  await sync();
}
export async function signOut() {
  if (state.busy) return;
  patch({ busy:true });
  try {
    // Local sign-out works offline; the server side is then finished at the next start.
    try { await api('/auth/logout', {}); } catch { await setSecret(LOGOUT_PENDING, '1').catch(() => {}); }
    await forgetSession();
  } finally { patch({ busy:false }); }
}
/** Drops the session on this device and returns to device records; the server session is already gone or expired. */
async function forgetSession() {
  await deleteSecret('mypa_session');
  delete saved.assistantName; persist(); // The name belongs to the account, not the phone.
  undo = null; patch({ assistantName:'', askName:false, session:null, scope:'guest', records:saved.scopes.guest!.records, conflicts:[], members:[], workspaces:[], undo:false, status:'' });
}
const SYNC_ID = /^[a-zA-Z0-9_-]{1,120}$/; // The server refuses the whole request for any other ID.
let reportedInvalid = '';
function itemName(record:Record<string,unknown>|undefined) {
  if (record?.kind === 'conversation') return ar() ? 'محادثة المساعد' : 'Assistant chat';
  return String(record?.title ?? record?.name ?? record?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
}
export async function sync() {
  if (state.busy || !state.session || state.scope === 'guest') return;
  patch({ busy:true, status:ar() ? 'جارٍ المزامنة…' : 'Syncing…' });
  const before = state.records, data = scopeData(), scope = state.scope, workspace = scope.split(':')[1], started = generation;
  try {
    const members = await api<Member[]>(`/workspaces/${workspace}/members`);
    patch({ members });
    // Records the server cannot accept stay on this device, out of the merge. One refused before, exactly as it is
    // now, is not sent again (a large note would otherwise go up every 30 seconds); editing it sends it again.
    const invalid = new Set<string>(), held = new Set<string>(), refused = data.refused ?? {};
    const mutations = mutationsFor(before, data.baseline, data.conflicts).filter(m => {
      if (!SYNC_ID.test(m.id)) { invalid.add(m.id); held.add(m.id); return false; }
      if (refused[m.id] === JSON.stringify(m.data)) { invalid.add(m.id); held.add(m.id); return false; }
      return true;
    });
    const conflicts = new Set(data.conflicts), rejected = new Set<string>();
    let result:SyncResult = { records:[], conflicts:[] };
    for (let i = 0; i < Math.max(1,mutations.length); i += 100) {
      result = await api<SyncResult>(`/workspaces/${workspace}/sync`, { mutations:mutations.slice(i,i+100) });
      result.conflicts.forEach(id => conflicts.add(id));
      result.rejected?.forEach(id => rejected.add(id));
      result.invalid?.forEach(({ id }) => invalid.add(id));
    }
    // Another tab saved, or the workspace changed (signed out, left the team), while this sync was on the network:
    // applying its result now would write into the wrong place. The server already has the changes it accepted,
    // so sync again from what is current; resending an accepted change is harmless.
    if (started !== generation || scope !== state.scope) { patch({ status:'' }); queueSync(); return; }
    const conflictStatus = ar() ? 'راجع التعارضات في الحساب' : 'Review conflicts in Account';
    const syncedStatus = ar() ? 'محفوظ في قاعدة البيانات' : 'Synced';
    const invalidStatus = ar() ? 'بعض العناصر محفوظة على الجهاز فقط' : 'Some items are only on this device';
    // Remember what the server refused this time, exactly as sent; anything no longer refused is forgotten.
    const sent = new Map(mutations.map(m => [m.id, m]));
    data.refused = Object.fromEntries([...invalid].filter(id => held.has(id) || sent.has(id)).map(id => [id, held.has(id) ? refused[id]! : JSON.stringify(sent.get(id)!.data)]));
    if(!mutations.length && [...invalid].every(id => held.has(id)) && !result.conflicts.length && result.records.every(r=>data.baseline[r.id]?.version===r.version)) {
      if (!invalid.size) reportedInvalid = '';
      patch({status:data.conflicts.length?conflictStatus:invalid.size?invalidStatus:syncedStatus});return;
    }
    const records = mergeRecords(before,state.records,result.records,[...conflicts,...invalid]);
    // The team role did not allow these edits: put back what the team has, so they are not resent on every sync.
    for (const id of rejected) { const kept = result.records.find(r => r.id === id && !r.deleted)?.data; if (kept) records[id] = kept; else delete records[id]; }
    if (rejected.size) patch({ error:ar() ? 'دورك في الفريق لا يسمح ببعض التعديلات، فرجعت كما كانت.' : 'Your team role does not allow some of those changes, so they were undone.' });
    // Explain invalid records once per set, not on every background sync.
    const invalidKey = [...invalid].sort().join(',');
    if (invalid.size && invalidKey !== reportedInvalid) {
      const names = [...invalid].map(id => itemName(records[id])).filter(Boolean).slice(0, 3);
      const list = names.length ? (ar() ? `: «${names.join('»، «')}»` : `: “${names.join('”, “')}”`) : '';
      patch({ error:ar()
        ? `تعذّر حفظ ${invalid.size} من العناصر في حسابك، وهي محفوظة على هذا الجهاز فقط${list}. اختصر الملاحظات أو المحادثات الطويلة جدًا، أو أعد إسناد مهام من غادروا الفريق.`
        : `${invalid.size} item${invalid.size === 1 ? '' : 's'} could not be saved to your account and ${invalid.size === 1 ? 'is' : 'are'} only on this device${list}. Shorten very long notes or chats, or reassign tasks from people who left the team.` });
    }
    reportedInvalid = invalidKey;
    result.records.forEach(r => { data.baseline[r.id] = r; });
    data.conflicts = [...conflicts]; setRecords(records);
    patch({ conflicts:data.conflicts, status:conflicts.size ? conflictStatus : invalid.size ? invalidStatus : syncedStatus });
  } catch (e) {
    // A server answer (it has a status) is not "offline": say what went wrong instead of waiting forever.
    if (typeof (e as { status?:unknown }).status === 'number') patch({ status:ar() ? 'لم تتم المزامنة' : 'Not synced', error:(e as Error).message });
    else patch({ status:ar() ? 'دون اتصال · تغييرات بانتظار الحفظ' : 'Offline / pending changes' });
    throw e;
  }
  finally { patch({ busy:false }); }
}
export function conflictVersions(id:string) { return { local:state.records[id], remote:scopeData().baseline[id]?.data }; }
export function resolve(id:string, choice:'local'|'remote') {
  if (state.busy) return;
  const data = scopeData();
  if (choice === 'remote') {
    const records = { ...state.records }, remote = data.baseline[id]?.data;
    if (remote) records[id] = remote; else delete records[id];
    setRecords(records);
  }
  data.conflicts = data.conflicts.filter(value => value !== id); patch({ conflicts:data.conflicts }); persist();
}
export function importGuest() {
  if (state.scope === 'guest') return;
  const records = { ...state.records };
  const user = state.session?.user;
  for (const [id,record] of Object.entries(saved.scopes.guest!.records)) if (!records[id]) {
    records[id] = { ...record }; delete records[id]!.assigneeId;
    if (record.kind === 'comment' && user) { records[id]!.by = user.id; records[id]!.name = user.name.slice(0, 80); } // Written on this device by whoever now signs in.
  }
  change(records);
}
// What the voice task screen has heard or drafted but not saved yet, so closing the screen or the app keeps it.
export type VoiceDraft = { text:string; drafts:unknown[]; reply:string };
const VOICE_DRAFT = 'mypa_voice_task_draft';
export async function loadVoiceDraft():Promise<VoiceDraft|null> {
  try { const value = JSON.parse(await AsyncStorage.getItem(VOICE_DRAFT) ?? 'null') as VoiceDraft|null; return value && (value.text?.trim() || value.drafts?.length) ? value : null; } catch { return null; }
}
export function saveVoiceDraft(value:VoiceDraft|null) {
  void (value && (value.text.trim() || value.drafts.length) ? AsyncStorage.setItem(VOICE_DRAFT,JSON.stringify(value)) : AsyncStorage.removeItem(VOICE_DRAFT)).catch(() => {});
}
/** How many records from offline use on this device are not yet in the current workspace. */
export const pendingGuestRecords = () => state.scope === 'guest' ? 0 : Object.keys(saved.scopes.guest?.records ?? {}).filter(id => !state.records[id]).length;
