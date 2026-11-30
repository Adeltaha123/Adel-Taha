import { useEffect,useRef,useState } from 'react';
import { AppState, Pressable, Text, View } from 'react-native';
import type { Task } from '../../../shared/domain';
import { checkInTime, scheduleKey, moveToTomorrow } from '../../../shared/checkins';
import { boardQuadrant, dayKey } from '../../../shared/productivity';
import { complete,put,reminderItems,updateTaskIn,useStore } from '../data/store';
import { completeTask } from '../../../shared/recurrence';
import { enableReminders,onCheckInResponse,scheduleCheckIns,type CheckInAction,type CheckInResponse } from '../platform/notifications';
import { Button,Icon,Label,useText,useTheme } from '../app/ui';
const SNOOZE_MS=30*60_000;
/** A task after a check-in answer (and, when a repeating task is done, its next occurrence); the same choices
 * appear on the notification and in the app. */
function answered(task:Task,action:Exclude<CheckInAction,'open'>|'dismiss'):Task[] {
  if(action==='done'){ const {done,next}=completeTask(task); return next?[done,next]:[done]; }
  if(action==='snooze') return [{...task,checkInAfter:Date.now()+SNOOZE_MS}];
  if(action==='tomorrow') return [moveToTomorrow(task)];
  return [{...task,checkInDismissedFor:scheduleKey(task)}];
}
const answer=(task:Task,action:Exclude<CheckInAction,'open'>|'dismiss')=>action==='done'?complete(task):put(answered(task,action)[0]!);
export function CheckIns() {
  const s=useStore(),t=useText(),c=useTheme(),[now,setNow]=useState(Date.now()),[status,setStatus]=useState('');
  const tasks=Object.values(s.records).filter(r=>r.kind==='task') as unknown as Task[];
  const name=s.session?.user.name ?? '';
  const ready=useRef(s.ready),latest=useRef(s.scope),languageRef=useRef(s.language),nameRef=useRef(name),briefingRef=useRef(s.briefing);
  ready.current=s.ready;latest.current=s.scope;languageRef.current=s.language;nameRef.current=name;briefingRef.current=s.briefing;
  useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),1000);const listener=AppState.addEventListener('change',v=>{if(v==='active')setNow(Date.now());});return()=>{clearInterval(timer);listener.remove();};},[]);
  // Reminders cover every workspace of the account, not only the one on screen (see reminderItems).
  // Morning briefings are scheduled in the same pass, from the same tasks (see notifications.ts). With push on, the
  // server sends the AI-written briefing instead, so the phone does not send a second one.
  const localBriefing=s.push==='on'?{...s.briefing,on:false}:s.briefing;
  useEffect(()=>{void scheduleCheckIns(reminderItems(),s.language,name,localBriefing).catch(()=>setStatus(t('Could not schedule notifications. Check device permissions.','تعذّر جدولة التنبيهات. راجع أذونات الجهاز.')));},[s.records,s.scope,s.workspaces,s.session,s.language,name,s.briefing,s.push]);
  useEffect(()=>()=>{void scheduleCheckIns([],s.language).catch(()=>{});},[]);
  // Buttons pressed on a notification: apply them to the task, in whichever workspace it is, if it still has the same
  // schedule. A tap that launched the app can arrive before saved data has loaded, so it waits until then.
  const pending=useRef<CheckInResponse[]>([]);
  function apply(){
    if(!ready.current) return;
    let changedElsewhere=false;
    for(const {action,scope,taskId,schedule} of pending.current.splice(0)) {
      if(action==='open') continue;
      const changed=updateTaskIn(scope,taskId,task=>!task.done&&(action==='done'||scheduleKey(task)===schedule)?answered(task,action):null);
      if(changed&&scope!==latest.current) changedElsewhere=true;
    }
    // A task in the workspace on screen reschedules through the effect above; one in another workspace does not
    // change what is on screen, so its new reminders (none after Done, one after a snooze) are scheduled here.
    if(changedElsewhere) void scheduleCheckIns(reminderItems(),languageRef.current,nameRef.current,briefingRef.current).catch(()=>{});
  }
  useEffect(()=>onCheckInResponse(response=>{pending.current.push(response);apply();}),[]);
  useEffect(apply,[s.ready]);
  // Tasks whose time has come, earliest first; one compact strip at a time, the next appears after an answer.
  const waiting=tasks.map(task=>({task,at:checkInTime(task)})).filter((v):v is {task:Task;at:number}=>v.at!==null&&v.at<=now).sort((a,b)=>a.at-b.at);
  const due=waiting[0]?.task;
  if(!due) return status?<View style={{paddingHorizontal:20}}><Label small>{status}</Label></View>:null;
  const today=dayKey(), ar=s.language==='ar', overdue=!!due.due&&due.due<today;
  const when=overdue
    ? t(`Overdue since ${new Date(`${due.due}T12:00:00`).toLocaleDateString('en-GB',{day:'numeric',month:'short'})}`,`متأخرة من ${new Date(`${due.due}T12:00:00`).toLocaleDateString('ar-EG',{day:'numeric',month:'short'})}`)
    : due.time ? t(`Today ${due.time} · done?`,`النهاردة ${due.time} · خلّصتها؟`) : t('Today · done?','النهاردة · خلّصتها؟');
  const pill=(label:string,onPress:()=>void,primary=false,a11y?:string)=><Pressable accessibilityRole="button" accessibilityLabel={a11y??label} onPress={onPress} hitSlop={4}
    style={({pressed})=>({height:32,paddingHorizontal:12,borderRadius:16,justifyContent:'center',backgroundColor:primary?c.accent:c.sunk,opacity:pressed?0.75:1})}>
    <Text style={{fontSize:13,fontWeight:'700',color:primary?c.onAccent:c.ink}}>{label}</Text></Pressable>;
  return <View style={{paddingHorizontal:20,paddingBottom:6}}>
    <View accessibilityRole="summary" style={{flexDirection:'row',gap:10,backgroundColor:c.surface,borderWidth:1,borderColor:overdue?c.q[1]:c.line,borderRadius:16,padding:10}}>
      <View style={{width:4,borderRadius:2,backgroundColor:c.q[boardQuadrant(due,today)]}}/>
      <View style={{flex:1,gap:8}}>
        <View style={{flexDirection:'row',alignItems:'flex-start',gap:8}}>
          <View style={{flex:1}}>
            <Text numberOfLines={1} style={{fontSize:15,fontWeight:'700',color:c.ink,textAlign:ar?'right':'left'}}>{due.title}</Text>
            <Text numberOfLines={1} style={{fontSize:12,color:overdue?c.q[1]:c.muted,textAlign:ar?'right':'left'}}>{when}{waiting.length>1?t(` · 1 of ${waiting.length}`,` · ١ من ${waiting.length}`):''}</Text>
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel={t('Dismiss','إغلاق')} onPress={()=>answer(due,'dismiss')} hitSlop={10} style={{padding:2}}><Icon name="close" size={16} color={c.faint} width={2}/></Pressable>
        </View>
        <View style={{flexDirection:'row',flexWrap:'wrap',gap:6}}>
          {pill(t('✓ Done','✓ تمّت'),()=>answer(due,'done'),true,t('Done','تمّت'))}
          {pill(t('⏰ 30 min','⏰ ٣٠ دقيقة'),()=>answer(due,'snooze'),false,t('In 30 min','بعد ٣٠ دقيقة'))}
          {pill(t('📅 Tomorrow','📅 بكرة'),()=>answer(due,'tomorrow'),false,t('Tomorrow','بكرة'))}
        </View>
      </View>
    </View>
  </View>;
}
export function ReminderPermission() {
  const t=useText(),[status,setStatus]=useState(''),s=useStore();
  return <View style={{gap:8}}><Button title={t('Enable task reminders','تفعيل تذكيرات المهام')} secondary onPress={()=>void enableReminders().then(async granted=>{setStatus(granted?t('Reminders enabled','تم تفعيل التذكيرات'):t('Allow notifications in device settings. Web check-ins work while the app is open.','اسمح بالتنبيهات في إعدادات الجهاز. في المتصفح تظهر التذكيرات أثناء فتح التطبيق.'));if(granted)await scheduleCheckIns(reminderItems(),s.language,s.session?.user.name ?? '',s.briefing);}).catch(()=>setStatus(t('Could not enable reminders.','تعذّر تفعيل التذكيرات.')))}/>{!!status&&<Label>{status}</Label>}</View>;
}
