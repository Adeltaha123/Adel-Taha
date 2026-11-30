import {useEffect,useRef,useState} from 'react';
import {Modal,ScrollView,View,Text,ActivityIndicator,TextInput,Pressable} from 'react-native';
import {randomUUID} from 'expo-crypto';
import type {AssistantAction} from '../../../../shared/assistant';
import {contextTasks,proposedRecord} from '../../../../shared/assistant';
import {clashWarning,scheduleClashes} from '../../../../shared/conflicts';
import {boardQuadrant,dayKey} from '../../../../shared/productivity';
import type {Task} from '../../../../shared/domain';
import {change,loadVoiceDraft,saveVoiceDraft,useStore} from '../../data/store';
import {understandTasks,voiceStatus} from '../../services/assistant';
import {VoiceInput} from '../VoiceInput';
import {Button,Card,Eyebrow,Field,IconButton,Label,Notice,Page,styles,useText} from '../../app/ui';
import {useTheme} from '../../app/theme';
import {SchedulePicker} from './SchedulePicker';
import {normalizeRepeat,repeatLabel} from '../../../../shared/recurrence';
import {QUADRANTS} from './quadrants';
type Draft=AssistantAction&{key:string};
const isArabic=(s:string)=>/[؀-ۿ]/.test(s);
/* Say one task or many in one go; the assistant splits them and every proposal stays editable until saved.
   Typed text from quick add arrives as initialText and is understood the same way as a recording. */
export function VoiceTask({close,initialText=''}:{close:()=>void;initialText?:string}) {
  const s=useStore(),t=useText(),c=useTheme(),[reason,setReason]=useState<string|null|undefined>(undefined),[text,setText]=useState(''),[drafts,setDrafts]=useState<Draft[]>([]),[reply,setReply]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false),[voiceBusy,setVoiceBusy]=useState(false),[open,setOpen]=useState<string|null>(null),alive=useRef(true),saved=useRef(false),loaded=useRef(false),[restored,setRestored]=useState(false),[autoText,setAutoText]=useState('');
  useEffect(()=>{void voiceStatus(!!s.session,t).then(r=>{if(alive.current)setReason(r);});
    void loadVoiceDraft().then(d=>{if(!alive.current)return;
      // Unsaved drafts from before are kept: typed text joins them instead of replacing them.
      if(d){setText(initialText?`${d.text}\n${initialText}`.trim():d.text);setDrafts(d.drafts as Draft[]);setReply(d.reply);setRestored(true);if(initialText&&!d.drafts.length)setAutoText(`${d.text}\n${initialText}`.trim());}
      else if(initialText){setText(initialText);setAutoText(initialText);}
      loaded.current=true;});
    return()=>{alive.current=false;};},[]);
  // Typed text is analysed as soon as the assistant is known to be available; otherwise it waits to be saved as written.
  useEffect(()=>{if(autoText&&reason===null){const value=autoText;setAutoText('');void interpret(value);}},[autoText,reason]);
  // Unsaved text and drafts are kept on the device until they are saved or the user starts over.
  useEffect(()=>{if(loaded.current&&!saved.current)saveVoiceDraft({text,drafts,reply});},[text,drafts,reply]);
  const available=reason===null;
  async function interpret(value:string,signal?:AbortSignal){
    setText(value);setError('');setReply('');setDrafts([]);if(!value.trim())return;setBusy(true);
    try{const result=await understandTasks(value,s.language,signal,s.assistantName,contextTasks(Object.values(s.records),dayKey()));if(!alive.current||signal?.aborted)return;
      const found=result.actions.filter(a=>a.type==='add_task').map(a=>({...a,key:randomUUID()}));
      setDrafts(found);if(found.length)setReply(result.reply);else setError(result.reply);
    }catch(e){if(alive.current&&!signal?.aborted)setError(e instanceof Error?e.message:String(e));}finally{if(alive.current)setBusy(false);}
  }
  const edit=(key:string,patch:Partial<Draft>)=>setDrafts(list=>list.map(d=>d.key===key?{...d,...patch}:d));
  // Each draft is checked against open tasks and the other drafts; the warnings follow any edit to the times.
  const existing=Object.values(s.records).filter(r=>r.kind==='task') as unknown as Task[];
  const slots=drafts.map(d=>({id:d.key,title:d.title,due:d.due,time:d.time}));
  const clashes=new Map(slots.map(slot=>[slot.id,clashWarning(scheduleClashes(slot,[...existing,...slots]),s.language)]));
  const clashCount=[...clashes.values()].filter(Boolean).length;
  function saveAll(list:AssistantAction[]){
    const valid=list.filter(a=>a.title.trim());if(saved.current||!valid.length)return;saved.current=true;
    const now=Date.now(),records={...s.records};
    valid.forEach((a,i)=>{const id=randomUUID();records[id]=proposedRecord({...a,title:a.title.trim().slice(0,500)},id,now+i) as unknown as Record<string,unknown>;});
    saveVoiceDraft(null);change(records);close(); // One change, so a single Undo removes the whole batch.
  }
  return <Modal visible animationType="slide" onRequestClose={close}><Page><ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
    <View style={[styles.row,{justifyContent:'space-between',flexWrap:'nowrap'}]}><View style={{flex:1,gap:4}}><Eyebrow>{initialText?t('NEW TASKS','مهام جديدة'):t('VOICE TASKS','مهام صوتية')}</Eyebrow><Label big>{initialText?t('Check them. Save them.','راجعها، وسجّلها.'):t('Say it. Save it.','قلها، وسجّلها.')}</Label></View><IconButton icon="close" label={t('Close','إغلاق')} onPress={close}/></View>
    <Label>{t('Say one task or ten in one go: "Call Ahmed tomorrow at 10, send the offer today, and follow up with Hala on Sunday."','قل مهمة واحدة أو عشرة مرة واحدة: «كلّم أحمد بكرة الساعة ١٠، وابعت العرض النهاردة، وتابع مع هالة يوم الحد».')}</Label>
    <Card>{reason===undefined?<ActivityIndicator color={c.accent}/>:<VoiceInput keepKey="tasks" available={available} unavailable={reason??undefined} onText={interpret} onBusyChange={setVoiceBusy}/>}</Card>
    {restored&&<Notice>{t('Your unsaved tasks from last time are back.','مهامك غير المحفوظة من المرة السابقة رجعت.')}</Notice>}
    {!!reason&&<Notice>{reason}</Notice>}
    {!drafts.length&&<><Field label={t('What you said','ما قلته')} placeholder={t('Or type your tasks here…','أو اكتب مهامك هنا…')} value={text} editable={!busy&&!voiceBusy} onChangeText={setText} multiline maxLength={4000}/>
      {!!text.trim()&&!busy&&<View style={{gap:10}}>
        {available&&<Button icon="assistant" title={t('Understand tasks','افهم المهام')} disabled={voiceBusy} onPress={()=>void interpret(text)}/>}
        <Button icon="check" secondary title={t('Save as written','حفظ كما هي')} disabled={voiceBusy} onPress={()=>saveAll([{type:'add_task',title:text,due:null,time:null,targetId:null}])}/></View>}</>}
    {busy&&<View style={[styles.row,{justifyContent:'center'}]}><ActivityIndicator color={c.accent}/><Label>{t('Splitting your tasks…','أقسّم مهامك…')}</Label></View>}
    {!!error&&<Notice tone="error">{error}</Notice>}
    {drafts.length>0&&<View style={{gap:12}}>
      <View style={[styles.row,{justifyContent:'space-between'}]}><Eyebrow>{t(`${drafts.length} TASK${drafts.length===1?'':'S'} READY`,`${drafts.length} مهام جاهزة`)}</Eyebrow><Pressable accessibilityRole="button" onPress={()=>{setDrafts([]);setReply('');setRestored(false);}}><Text style={{color:c.accent,fontWeight:'600'}}>{t('Start over','ابدأ من جديد')}</Text></Pressable></View>
      {!!reply&&<Label small>{reply}</Label>}
      {clashCount>0&&<Notice tone="error">{t(clashCount===1?'One of these clashes with your schedule. Check the warning below.':`${clashCount} of these clash with your schedule. Check the warnings below.`,clashCount===1?'واحدة من دول متعارضة مع مواعيدك. شوف التنبيه تحت.':`${clashCount} منهم متعارضين مع مواعيدك. شوف التنبيهات تحت.`)}</Notice>}
      {drafts.map(d=>{const q=QUADRANTS.find(x=>x.q===boardQuadrant({q:d.priority,due:d.due}))??QUADRANTS[1]!,expanded=open===d.key,clash=clashes.get(d.key),rule=normalizeRepeat(d.repeat,d.due);
        return <View key={d.key} style={{backgroundColor:c.surface,borderRadius:18,borderWidth:1,borderColor:c.line,overflow:'hidden'}}>
          <View style={{height:4,backgroundColor:c.q[q.q]}}/>
          <View style={{padding:14,gap:10}}>
            <View style={{flexDirection:'row',alignItems:'flex-start',gap:8}}>
              <TextInput accessibilityLabel={t('Task title','عنوان المهمة')} value={d.title} maxLength={500} multiline onChangeText={title=>edit(d.key,{title})} style={{flex:1,fontSize:16,fontWeight:'600',color:c.ink,padding:0,textAlign:isArabic(d.title)?'right':'left'}}/>
              <IconButton icon="close" size={32} label={t('Remove','حذف')} onPress={()=>setDrafts(list=>list.filter(x=>x.key!==d.key))}/></View>
            <View style={[styles.row,{gap:6}]}>
              {QUADRANTS.map(x=>{const on=x.q===q.q;return <Pressable key={x.q} accessibilityRole="button" accessibilityState={{selected:on}} accessibilityLabel={t(x.en,x.ar)} onPress={()=>edit(d.key,{priority:x.q})} style={{paddingHorizontal:10,paddingVertical:5,borderRadius:999,borderWidth:1,borderColor:on?c.q[x.q]:c.line,backgroundColor:on?c.q[x.q]:'transparent'}}><Text style={{fontSize:12,fontWeight:'700',color:on?'#fff':c.muted}}>{t(x.en,x.ar)}</Text></Pressable>;})}</View>
            <Pressable accessibilityRole="button" onPress={()=>setOpen(expanded?null:d.key)}><Text style={{fontSize:13,fontWeight:'600',color:d.due||rule?c.accent:c.muted}}>{d.due?`📅 ${d.due}${d.time?` · ${d.time}`:''}`:rule?'':t('+ Add a date','+ أضف موعداً')}{rule?`${d.due?' · ':''}↻ ${repeatLabel(rule,s.language)}`:''}</Text></Pressable>
            {!!clash&&<Notice tone="error">{clash}</Notice>}
            {expanded&&<SchedulePicker due={d.due} time={d.time} onChange={(due,time)=>edit(d.key,{due,time})}/>}
            {expanded&&!!rule&&<Button title={t("Don't repeat",'بدون تكرار')} secondary onPress={()=>edit(d.key,{repeat:null})}/>}
          </View></View>;})}
      <Button icon="check" title={drafts.length===1?t('Save this task','حفظ هذه المهمة'):t(`Save all ${drafts.length} tasks`,`حفظ كل المهام (${drafts.length})`)} disabled={!drafts.some(d=>d.title.trim())} onPress={()=>saveAll(drafts)}/>
      <Label small>{t('Nothing is added until you save. One Undo removes the whole batch.','لن يُضاف شيء قبل الحفظ. زر تراجع واحد يلغي الدفعة كلها.')}</Label></View>}
  </ScrollView></Page></Modal>;
}
