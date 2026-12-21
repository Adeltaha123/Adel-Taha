import {useEffect,useRef,useState} from 'react';
import {AppState,Pressable,Text,View} from 'react-native';
import {RecordingPresets,setAudioModeAsync,useAudioRecorder,useAudioRecorderState} from 'expo-audio';
import {microphoneAllowed} from '../platform/microphone';
import * as Speech from 'expo-speech';
import {discardRecording,forgetKept,keepRecording,keptRecording} from '../platform/voice';
import {canListenLive,startLiveSpeech,stopTryingLive,type LiveSpeech} from '../platform/live-speech';
import {transcribe} from '../services/assistant';
import {useStore} from '../data/store';
import {Button,Icon,IconButton,Notice,useText,useTheme} from '../app/ui';
type Phase='idle'|'preparing'|'recording'|'paused'|'transcribing'|'understanding';
const LIMIT=120; // Seconds of speech; paused time does not count.
const join=(...parts:string[])=>parts.map(p=>p.trim()).filter(Boolean).join(' ');
/* One voice input for every entry point. Where the phone or browser can recognize speech itself, words appear live
   while the user speaks and the text is handed to the caller the moment they stop: no upload, no waiting.
   Otherwise (Expo Go, Firefox, or live recognition failing) it records, uploads the file for transcription, and
   hands over the text. Either way a session can be paused and continued, and leaving the app or the screen locking
   pauses it, so nothing ends until the user stops it. A finished recording is kept until its text arrives, so a
   failed upload can be retried. */
export function VoiceInput({available,onText,onBusyChange,compact=false,unavailable,keepKey}:{available:boolean;onText:(text:string,signal:AbortSignal)=>Promise<void>|void;onBusyChange?:(busy:boolean)=>void;compact?:boolean;unavailable?:string;keepKey?:string}) {
  const t=useText(),s=useStore(),c=useTheme(),[phase,setPhase]=useState<Phase>('idle'),[error,setError]=useState(''),[kept,setKept]=useState<string|null>(null),[heard,setHeard]=useState(''),[liveMs,setLiveMs]=useState(0);
  const recorder=useAudioRecorder({...RecordingPresets.HIGH_QUALITY,numberOfChannels:1,sampleRate:24000,bitRate:48000}),status=useAudioRecorderState(recorder,250);
  const current=useRef<Phase>('idle'),generation=useRef(0),alive=useRef(true),controller=useRef<AbortController|null>(null),keptUri=useRef<string|null>(null);
  // Live mode: the running session, what earlier sessions heard (before a pause), and the speaking time so far.
  const live=useRef<LiveSpeech|null>(null),liveMode=useRef(false),before=useRef(''),clock=useRef({total:0,since:0});
  // A pause saves what was heard when its session has finished stopping; Stop and Continue wait for that first.
  const pausing=useRef<Promise<void>>(Promise.resolve());
  function transition(value:Phase){current.current=value;if(alive.current){setPhase(value);onBusyChange?.(value!=='idle');}}
  function keep(uri:string|null){keptUri.current=uri;if(alive.current)setKept(uri);if(keepKey)void(uri?keepRecording(keepKey,uri):forgetKept(keepKey));}
  async function drop(){const uri=keptUri.current;keep(null);if(uri)await discardRecording(uri);}
  const tick=()=>clock.current.total+(clock.current.since?Date.now()-clock.current.since:0);
  function clockRun(on:boolean){clock.current=on?{...clock.current,since:Date.now()}:{total:tick(),since:0};}
  function endLive(){live.current?.abort();live.current=null;liveMode.current=false;before.current='';clock.current={total:0,since:0};if(alive.current){setHeard('');setLiveMs(0);}}
  async function cancel(){generation.current++;controller.current?.abort();
    if(liveMode.current){endLive();transition('idle');return;}
    try{if(current.current==='recording'||current.current==='paused')await recorder.stop();await drop();const uri=recorder.uri;if(uri)await discardRecording(uri);}catch{}finally{void setAudioModeAsync({allowsRecording:false}).catch(()=>{});transition('idle');}}

  /** Hands finished text to the caller: the step after transcription, and all that is left in live mode. */
  async function deliver(text:string,run:number){
    controller.current=new AbortController();transition('understanding');
    try{await onText(text,controller.current.signal);}
    catch(e){if(alive.current&&run===generation.current)setError(e instanceof Error?e.message:String(e));}
    finally{if(alive.current&&run===generation.current){transition('idle');setHeard('');}}
  }
  /** Starts (or continues after a pause) live listening. Resolves false when live recognition is not possible. */
  async function listen(run:number){
    let session:LiveSpeech;
    try{session=await startLiveSpeech(s.language,text=>{if(alive.current&&run===generation.current)setHeard(join(before.current,text));},code=>void liveEnded(run,code));}
    // Not possible here, including speech recognition being refused while the microphone is allowed: record instead
    // (the recorder asks for the microphone itself and explains if that is refused too).
    catch{stopTryingLive();return false;}
    if(run!==generation.current){session.abort();return true;}
    live.current=session;liveMode.current=true;clockRun(true);transition('recording');return true;
  }
  /** Live recognition stopped by itself: send what was heard, or explain, or switch to recording. */
  async function liveEnded(run:number,code:string){
    // Only while listening: once Stop or Pause has taken the session, they deliver or keep its words themselves.
    if(run!==generation.current||!liveMode.current||current.current!=='recording')return;
    transition('transcribing');
    const text=join(before.current,live.current?await live.current.stop():'');live.current=null;clockRun(false);
    if(text){before.current='';clock.current={total:0,since:0};liveMode.current=false;await deliver(text,run);return;}
    endLive();
    if(code==='no-speech'){setError(t('Nothing was heard. Please try again.','لم أسمع شيئاً. حاول مرة أخرى.'));transition('idle');return;}
    // The recognizer does not work here (refused permission, no connection for it, or a browser that only pretends
    // to support it): record instead.
    stopTryingLive();transition('idle');void start();
  }

  /** Pauses. Live: what was heard so far is kept. Recording: if the device cannot pause, the recording so far is kept to send. */
  function pause(){
    if(current.current!=='recording')return;
    if(liveMode.current){const session=live.current,run=generation.current;live.current=null;clockRun(false);transition('paused');
      pausing.current=(session?session.stop():Promise.resolve('')).then(text=>{if(run!==generation.current)return;before.current=join(before.current,text);if(alive.current)setHeard(before.current);});return;}
    try{recorder.pause();transition('paused');}
    catch{transition('transcribing');void finish().then(()=>transition('idle'),e=>{if(alive.current)setError(e instanceof Error?e.message:String(e));transition('idle');});}
  }
  /** Continues after a pause. If the microphone was taken away meanwhile, what was said is kept to send. */
  async function proceed(){
    if(current.current!=='paused')return;
    if(liveMode.current){
      // Busy at once, so a second tap cannot start a second session; a new run number, so a Cancel meanwhile makes
      // the session that is still starting stop as soon as it exists.
      transition('preparing');await pausing.current;const run=++generation.current;
      if(!await listen(run)&&run===generation.current){transition('paused');await stop();}
      return;
    }
    try{await setAudioModeAsync({allowsRecording:true,playsInSilentMode:true});recorder.record();transition('recording');}
    catch{transition('transcribing');try{await finish();setError(t('The recording could not continue. What you said so far is saved below.','تعذّر استكمال التسجيل. ما قلته حتى الآن محفوظ بالأسفل.'));}catch(e){setError(e instanceof Error?e.message:String(e));}transition('idle');}
  }
  /** Ends the recording and keeps its file; nothing is uploaded yet. */
  async function finish(){await recorder.stop();await setAudioModeAsync({allowsRecording:false});const uri=recorder.uri;if(!uri)throw new Error(t('Nothing was recorded. Please try again.','لم يتم تسجيل صوت. حاول مرة أخرى.'));keep(uri);return uri;}
  async function send(uri:string){
    const run=++generation.current;transition('transcribing');setError('');controller.current=new AbortController();
    try{const result=await transcribe(uri,s.language,controller.current.signal);if(!alive.current||run!==generation.current)return;
      await drop();await deliver(result.text,run);
    }catch(e){if(alive.current&&run===generation.current){setError(e instanceof Error?e.message:String(e));transition('idle');}}
  }
  async function stop(){
    if(current.current!=='recording'&&current.current!=='paused')return;
    if(liveMode.current){
      // Busy at once: a second Stop (a double tap, or the time limit at the same moment) or a Pause does nothing.
      transition('transcribing');await pausing.current;
      const run=generation.current,session=live.current;live.current=null;clockRun(false);
      const text=join(before.current,session?await session.stop():'');endLive();
      if(run!==generation.current)return;
      if(!text){setError(t('Nothing was heard. Please try again.','لم أسمع شيئاً. حاول مرة أخرى.'));transition('idle');return;}
      await deliver(text,run);return;
    }
    transition('transcribing');
    try{await send(await finish());}catch(e){if(alive.current){setError(e instanceof Error?e.message:String(e));transition('idle');}}
  }
  useEffect(()=>{alive.current=true;
    if(keepKey)void keptRecording(keepKey).then(uri=>{if(alive.current&&uri&&!keptUri.current){keptUri.current=uri;setKept(uri);}});
    // Leaving the app or locking the screen pauses; the user continues or sends when they are back.
    const sub=AppState.addEventListener('change',state=>{if(state!=='active')pause();});
    return()=>{alive.current=false;sub.remove();generation.current++;controller.current?.abort();live.current?.abort();try{void recorder.stop().catch(()=>{});}catch{}void setAudioModeAsync({allowsRecording:false}).catch(()=>{});};},[]);
  async function start(){
    if(current.current!=='idle')return;setError('');
    if(!available){setError(unavailable??t('Voice-to-text is temporarily unavailable. You can type instead.','تحويل الصوت إلى نص غير متاح حالياً. يمكنك الكتابة بدلاً من ذلك.'));return;}
    await drop(); // A new recording replaces an unsent one.
    const run=++generation.current;transition('preparing');
    try{await Speech.stop();
      if(canListenLive()){before.current='';clock.current={total:0,since:0};setHeard('');if(await listen(run))return;}
      if(!await microphoneAllowed())throw new Error(t('Allow microphone access in your device settings.','اسمح باستخدام الميكروفون في إعدادات الجهاز.'));if(run!==generation.current)return;
      await setAudioModeAsync({allowsRecording:true,playsInSilentMode:true});await recorder.prepareToRecordAsync();if(run!==generation.current){await setAudioModeAsync({allowsRecording:false});return;}recorder.record();transition('recording');
    }catch(e){if(alive.current&&run===generation.current){setError(micProblem(e));transition('idle');}}
  }
  /** Why the microphone could not be opened, in words the person can act on. */
  function micProblem(e:unknown){
    const name=(e as {name?:string})?.name??'';
    if(name==='NotAllowedError'||name==='SecurityError'||name==='PermissionDeniedError')return t('My PA is not allowed to use the microphone. Allow it in the browser: tap the icon next to the address (🔒 or ⓘ) → Permissions → Microphone → Allow, then try again. In the installed app, allow it in the phone\'s settings for the browser.','My PA مش مسموح له يستخدم الميكروفون. اسمح له من المتصفح: دوس على العلامة اللي جنب العنوان (🔒 أو ⓘ) ← الأذونات ← الميكروفون ← سماح، وجرّب تاني. لو فاتحه من الشاشة الرئيسية، اسمح للمتصفح بالميكروفون من إعدادات الموبايل.');
    if(name==='NotFoundError'||name==='OverconstrainedError')return t('No microphone was found on this device.','مفيش ميكروفون على الجهاز ده.');
    if(name==='NotReadableError'||name==='AbortError'||name==='TrackStartError')return t('The microphone is busy: another app or a call is using it. Close it and try again.','الميكروفون مشغول: فيه تطبيق تاني أو مكالمة بتستخدمه. اقفله وجرّب تاني.');
    return e instanceof Error?e.message:String(e);
  }
  // The speaking time: the recorder reports it; in live mode it is counted here.
  useEffect(()=>{if(phase!=='recording'||!liveMode.current)return;const timer=setInterval(()=>setLiveMs(tick()),250);return()=>clearInterval(timer);},[phase]);
  const elapsed=liveMode.current?liveMs:status.durationMillis;
  useEffect(()=>{if(phase==='recording'&&elapsed>=LIMIT*1000)void stop();},[elapsed]);
  const recording=phase==='recording',paused=phase==='paused',live_=recording||paused,busy=phase!=='idle'&&!live_,seconds=Math.floor(elapsed/1000);
  const caption=recording?`${t('Listening','أسمعك')} · ${seconds} / ${LIMIT} ${t('sec','ث')}`:paused?`${t('Paused','متوقف مؤقتاً')} · ${seconds} / ${LIMIT} ${t('sec','ث')}`:phase==='preparing'?t('Opening microphone…','فتح الميكروفون…'):phase==='transcribing'?t('Transcribing your voice…','تحويل كلامك إلى نص…'):phase==='understanding'?t('Understanding…','أفهم كلامك…'):t('Tap and speak','اضغط وتحدّث');
  // The words heard so far, shown while speaking and while they are being understood.
  const words=!!heard&&phase!=='idle'&&<Text accessibilityLabel={t('Heard so far','ما سمعته حتى الآن')} style={{alignSelf:'stretch',color:c.ink,fontSize:compact?14:16,lineHeight:compact?20:24,textAlign:/[؀-ۿ]/.test(heard)?'right':'left',writingDirection:/[؀-ۿ]/.test(heard)?'rtl':'ltr'}}>{heard}</Text>;
  // The big button: start, stop and send, or continue after a pause.
  const main=()=>void(recording?stop():paused?proceed():start());
  const mainLabel=recording?t('Stop recording','إيقاف التسجيل'):paused?t('Continue recording','متابعة التسجيل'):t('Start recording','ابدأ التسجيل');
  const unsent=phase==='idle'&&!!kept&&<View style={{gap:8,alignSelf:'stretch'}}>
    <Notice>{t('Your last recording is saved but not turned into text yet.','تسجيلك الأخير محفوظ ولم يتحول إلى نص بعد.')}</Notice>
    <Button icon="send" title={t('Try again','حاول مرة أخرى')} disabled={!available} onPress={()=>void send(kept)}/>
    <Button title={t('Delete recording','حذف التسجيل')} secondary onPress={()=>void drop()}/></View>;
  if(compact)return <View style={{gap:8}}>
    <View style={{flexDirection:'row',alignItems:'center',gap:10}}><IconButton icon={recording?'stop':'mic'} label={recording?t('Stop recording','إيقاف التسجيل'):paused?t('Continue recording','متابعة التسجيل'):t('Voice message','رسالة صوتية')} tone={live_?c.record:undefined} disabled={busy} onPress={main}/>
      {recording&&<IconButton icon="pause" size={36} label={t('Pause recording','إيقاف مؤقت')} onPress={pause}/>}
      {paused&&<IconButton icon="stop" size={36} label={t('Stop and send','إيقاف وإرسال')} onPress={()=>void stop()}/>}
      {phase!=='idle'&&<Text style={{color:live_?c.record:c.muted,fontSize:13,fontWeight:'600'}}>{caption}</Text>}</View>
    {words}{!!error&&<Notice tone="error">{error}</Notice>}{unsent}</View>;
  return <View style={{alignItems:'center',gap:14,paddingVertical:16}}>
    <View style={{width:132,height:132,borderRadius:66,alignItems:'center',justifyContent:'center',backgroundColor:live_?c.dangerSoft:c.accentSoft}}>
      <Pressable accessibilityRole="button" accessibilityLabel={mainLabel} disabled={busy} onPress={main} style={({pressed})=>({width:92,height:92,borderRadius:46,backgroundColor:recording?c.record:c.accent,alignItems:'center',justifyContent:'center',opacity:busy?.5:pressed?.85:1})}>
        <Icon name={recording?'stop':'mic'} size={36} color={c.onAccent} width={2}/></Pressable></View>
    <Text style={{fontSize:17,fontWeight:'700',color:live_?c.record:c.ink}}>{caption}</Text>
    {live_&&<View style={{width:200,height:6,borderRadius:3,backgroundColor:c.sunk,overflow:'hidden'}}><View style={{width:`${Math.min(100,seconds/LIMIT*100)}%`,height:6,backgroundColor:c.record}}/></View>}
    {words}
    {recording&&<Button title={t('Pause','إيقاف مؤقت')} icon="pause" secondary onPress={pause}/>}
    {paused&&<Button title={t('Stop and send','إيقاف وإرسال')} icon="send" onPress={()=>void stop()}/>}
    {phase!=='idle'&&<Button title={t('Cancel recording','إلغاء التسجيل')} secondary onPress={()=>void cancel()}/>}
    {!!error&&<Notice tone="error">{error}</Notice>}{unsent}
  </View>;
}
