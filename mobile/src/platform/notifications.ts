import { Platform } from 'react-native';
import type { Task, Language } from '../../../shared/domain';
import { upcomingCheckIns, scheduleKey, checkInMessage } from '../../../shared/checkins';
import { briefingFor, type BriefingSettings } from '../../../shared/briefing';
import { dayKey } from '../../../shared/productivity';
let queue=Promise.resolve();
const answered=new Set<string>(); // A launch tap can arrive both as the last response and through the listener.
async function notifications() { return await import('expo-notifications'); }
export type CheckInAction = 'done'|'snooze'|'tomorrow'|'open';
export type CheckInResponse = { action:CheckInAction; scope:string; taskId:string; schedule:string };
const CATEGORY='mypa-checkin';
/** The buttons under each check-in. They open the app, which applies the choice to the task. */
async function setCategory(language:Language) {
  const n=await notifications(), ar=language==='ar';
  await n.setNotificationCategoryAsync(CATEGORY,[
    { identifier:'done', buttonTitle:ar?'✅ تمّت':'✅ Done', options:{ opensAppToForeground:true } },
    { identifier:'snooze', buttonTitle:ar?'⏰ بعد ٣٠ دقيقة':'⏰ In 30 min', options:{ opensAppToForeground:true } },
    { identifier:'tomorrow', buttonTitle:ar?'📅 بكرة':'📅 Tomorrow', options:{ opensAppToForeground:true } },
  ]);
}
const CHANNEL='mypa-checkins';
/** Android shows nothing for a channel that does not exist, and permission can be granted without the Enable
 * button ever being pressed (Android 12 and older, a reinstall), so the channel is made before every scheduling. */
async function ensureChannel(n:Awaited<ReturnType<typeof notifications>>) {
  if(Platform.OS==='android') await n.setNotificationChannelAsync(CHANNEL,{name:'My PA · تذكير المهام',importance:n.AndroidImportance.HIGH});
}
export async function enableReminders() {
  if(Platform.OS==='web') return false;
  const n=await notifications();
  await ensureChannel(n);
  return (await n.requestPermissionsAsync()).granted;
}
const BRIEFING_DAYS = 7, NOTIFICATION_BUDGET = 60; // iPhones keep at most 64 scheduled notifications per app.
/** The morning briefings for the next week, each from that day's tasks as they are now (rescheduled on every change).
 * None while there is no open task at all, so an empty app does not send "nothing today" every morning. */
function briefings(tasks:Task[],settings:BriefingSettings|undefined,language:Language,name:string,now:number) {
  if(!settings?.on||!tasks.some(t=>!t.done)) return [];
  const [hours,minutes]=settings.time.split(':').map(Number), out:{at:number;title:string;body:string}[]=[];
  for(let d=0;d<BRIEFING_DAYS;d++){
    const at=new Date(now); at.setDate(at.getDate()+d); at.setHours(hours!,minutes!,0,0);
    if(at.getTime()<=now) continue;
    const {title,body}=briefingFor(tasks,dayKey(at),language,name,at.getTime());
    out.push({at:at.getTime(),title,body});
  }
  return out;
}
/** Replaces all of the app's scheduled notifications: check-ins for `items` (tasks from every workspace, each with
 * its own workspace, so answering one changes the right task whichever workspace is on screen) and, when
 * `briefing` is on, a morning briefing for each of the next days. */
export function scheduleCheckIns(items:{ scope:string; task:Task }[],language:Language,name='',briefing?:BriefingSettings) {
  queue=queue.catch(()=>{}).then(async()=>{
    if(Platform.OS==='web') return;
    const n=await notifications();
    const existing=await n.getAllScheduledNotificationsAsync();
    for(const item of existing) if(item.content.data?.mypa===true) await n.cancelScheduledNotificationAsync(item.identifier);
    if(!items.length) for(const item of await n.getPresentedNotificationsAsync()) if(item.request.content.data?.mypa===true) await n.dismissNotificationAsync(item.request.identifier);
    if(!(await n.getPermissionsAsync()).granted) return;
    await ensureChannel(n);
    n.setNotificationHandler({handleNotification:async()=>({shouldShowBanner:true,shouldShowList:true,shouldPlaySound:true,shouldSetBadge:false})});
    await setCategory(language);
    const scopeOf=new Map(items.map(item=>[item.task,item.scope])), tasks=items.map(item=>item.task), now=Date.now();
    const mornings=briefings(tasks,briefing,language,name,now);
    for(const {at,title,body} of mornings)
      await n.scheduleNotificationAsync({content:{title,body,sound:'default',data:{mypa:true,briefing:true}},trigger:{type:n.SchedulableTriggerInputTypes.DATE,date:new Date(at),channelId:CHANNEL}});
    for(const {task,at,kind} of upcomingCheckIns(tasks,now,NOTIFICATION_BUDGET-mornings.length)) {
      const message=checkInMessage(task,kind,at,language,name);
      await n.scheduleNotificationAsync({content:{...message,sound:'default',categoryIdentifier:CATEGORY,data:{mypa:true,scope:scopeOf.get(task)!,taskId:task.id,schedule:scheduleKey(task)}},trigger:{type:n.SchedulableTriggerInputTypes.DATE,date:new Date(at),channelId:CHANNEL}});
    }
  });
  return queue;
}
/** Calls back for each check-in the user answers, including the one that launched the app. Returns an unsubscribe function. */
export function onCheckInResponse(handle:(response:CheckInResponse)=>void) {
  if(Platform.OS==='web') return ()=>{};
  let subscription:{remove:()=>void}|null=null, stopped=false;
  void notifications().then(async n=>{
    const read=(r:import('expo-notifications').NotificationResponse|null)=>{
      const data=r?.notification.request.content.data;
      if(!r||data?.mypa!==true||typeof data.taskId!=='string'||typeof data.scope!=='string') return;
      const id=`${r.notification.request.identifier}:${r.actionIdentifier}`;
      if(answered.has(id)) return; answered.add(id);
      const action=(['done','snooze','tomorrow'] as const).find(a=>a===r.actionIdentifier) ?? 'open';
      handle({ action, scope:data.scope, taskId:data.taskId, schedule:String(data.schedule ?? '') });
      void n.dismissNotificationAsync(r.notification.request.identifier).catch(()=>{});
    };
    const last=await n.getLastNotificationResponseAsync();
    if(stopped) return;
    if(last){ await n.clearLastNotificationResponseAsync(); read(last); }
    if(stopped) return; // Unsubscribed while the launch tap was being read: never add a listener nobody removes.
    subscription=n.addNotificationResponseReceivedListener(read);
  }).catch(()=>{}); // Notifications unavailable here: there are no answers to listen for.
  return ()=>{ stopped=true; subscription?.remove(); };
}
