import { test, expect, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
// Every test starts with PIN 1234 set and a recent unlock, so the lock screen only appears in its own test.
const PIN='test:'+createHash('sha256').update('test:1234').digest('hex');
// Headless Chromium has a speech recognizer that cannot hear, so voice tests use record-and-upload unless a test
// installs its own scripted recognizer (see the live voice tests).
// The site runs under the real Content-Security-Policy (mobile/public/_headers); any test that makes the browser block
// something fails, so a policy too strict for some screen is caught here rather than by users.
const blocked=new WeakMap<Page,string[]>();
// A new account's recovery code is shown once in a window that waits for "I saved it".
async function savedRecoveryCode(page:Page){ await expect(page.getByLabel('Your recovery code',{exact:true})).toHaveText(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/); await page.getByRole('button',{name:'I saved it',exact:true}).click(); }
test.beforeEach(async({page})=>{const found:string[]=[];blocked.set(page,found);page.on('console',m=>{if(/Content Security Policy/i.test(m.text()))found.push(m.text());});});
test.afterEach(async({page})=>{expect(blocked.get(page)??[],'Content-Security-Policy violations').toEqual([]);});
test.beforeEach(async({page})=>{await page.addInitScript(pin=>{delete (window as any).SpeechRecognition;delete (window as any).webkitSpeechRecognition;if(!localStorage.getItem('mypa_expo_v1'))localStorage.setItem('mypa_expo_v1',JSON.stringify({scopes:{guest:{records:{},baseline:{},conflicts:[]}},language:'en',focusEnd:null}));if(!localStorage.getItem('mypa_pin'))localStorage.setItem('mypa_pin',pin);sessionStorage.setItem('mypa_unlocked_at',String(Date.now()));},PIN);});
test('fresh install opens Arabic login and exposes Arabic voice input',async({page})=>{
  await page.addInitScript(()=>localStorage.removeItem('mypa_expo_v1'));
  await page.goto('/');await expect(page.getByText('أهلاً بعودتك',{exact:true})).toBeVisible();
  await page.screenshot({path:'mobile/.expo/preview-login-arabic.png'});
  await page.getByRole('button',{name:'المتابعة دون حساب',exact:true}).click();
  await page.getByRole('button',{name:'المساعد',exact:true}).click();
  await page.getByRole('button',{name:'رسالة صوتية',exact:true}).click();
  await expect(page.getByText('سجّل الدخول من الحساب لتفعيل الصوت والذكاء الاصطناعي. يمكنك كتابة المهام وحفظها الآن.',{exact:true}).first()).toBeVisible();
});
test('the centre mic opens voice tasks and saves a typed task without AI',async({page})=>{
  await page.addInitScript(()=>localStorage.removeItem('mypa_expo_v1'));
  await page.goto('/');await page.getByRole('button',{name:'English',exact:true}).click();
  await page.getByRole('button',{name:'Continue offline',exact:true}).click();
  await page.getByRole('button',{name:'Say a task',exact:true}).click();
  await expect(page.getByText('Say it. Save it.',{exact:true})).toBeVisible();
  await page.getByLabel('What you said',{exact:true}).fill('Call the bank');
  await page.getByRole('button',{name:'Save as written',exact:true}).click();
  await page.getByRole('button',{name:'Tasks',exact:true}).click();
  await expect(page.getByText('Call the bank',{exact:true})).toBeVisible();
});
test('login, picked schedule, check-in and database autosave work together',async({page})=>{
  test.setTimeout(180000);
  const email=`login-${Date.now()}@example.test`,password='long-password-123';
  await page.goto('/');await expect(page.getByText('Welcome back',{exact:true})).toBeVisible();
  await page.screenshot({path:'mobile/.expo/preview-login.png'});
  await page.getByRole('button',{name:'Register instead',exact:true}).click();
  await page.getByLabel('Name',{exact:true}).fill('Calendar User');await page.getByLabel('Email',{exact:true}).fill(email);await page.getByLabel('Password (10+ characters)',{exact:true}).fill(password);
  await page.getByRole('button',{name:'Create account',exact:true}).click(); await savedRecoveryCode(page);
  await page.getByRole('button',{name:'Tasks',exact:true}).click();await page.getByRole('button',{name:'Add task',exact:true}).click();
  await page.getByLabel('Title',{exact:true}).fill('Scheduled database task');
  await page.getByRole('button',{name:'Choose date',exact:true}).click();await page.getByRole('button',{name:'Previous month',exact:true}).click();
  await page.screenshot({path:'mobile/.expo/preview-calendar.png'});
  await page.getByRole('button',{name:/^\d{4}-\d{2}-01$/}).click();
  await page.getByRole('button',{name:'09:00',exact:true}).click();await page.getByRole('button',{name:'00',exact:true}).first().click();await page.getByRole('button',{name:'Set time',exact:true}).click();
  await page.getByRole('button',{name:'Save task',exact:true}).click();
  // The compact check-in strip: title, when it was due, and Done / 30 min / Tomorrow.
  await expect(page.getByRole('button',{name:'In 30 min',exact:true})).toBeVisible();
  await page.screenshot({path:'mobile/.expo/preview-checkin.png'});
  await page.getByRole('button',{name:'In 30 min',exact:true}).click();await expect(page.getByRole('button',{name:'In 30 min',exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'Complete',exact:true}).click();
  const auth=await page.request.post('http://127.0.0.1:3012/api/auth/login',{data:{email,password}});const token=(await auth.json()).token;
  const headers={authorization:`Bearer ${token}`};const workspaces=await(await page.request.get('http://127.0.0.1:3012/api/workspaces',{headers})).json();
  await expect.poll(async()=>{const result=await(await page.request.post(`http://127.0.0.1:3012/api/workspaces/${workspaces[0].id}/sync`,{headers,data:{mutations:[]}})).json();return result.records.find((r:any)=>r.data?.title==='Scheduled database task')?.data?.done;}).toBe(true);
  await page.getByRole('button',{name:'Account',exact:true}).click();await page.getByRole('button',{name:'Sign out',exact:true}).click();
  await page.getByLabel('Email',{exact:true}).fill(email);await page.getByLabel('Password (10+ characters)',{exact:true}).fill(password);await page.getByRole('button',{name:'Sign in',exact:true}).click();
  await page.getByRole('button',{name:'Tasks',exact:true}).click();await page.getByRole('button',{name:'Show completed',exact:true}).click();await expect(page.getByText('Scheduled database task',{exact:true})).toBeVisible();
});
test('Expo interface creates and persists tasks, undo, notes, habits, commands and Arabic',async ({ page }) => {
  test.setTimeout(180_000);
  const errors:string[] = []; page.on('pageerror',e => errors.push(e.message));
  await page.goto('/'); await page.getByRole('button',{name:'Continue offline',exact:true}).click();
  await page.screenshot({ path:'mobile/.expo/preview-today.png' });
  await page.getByRole('button',{ name:'Tasks',exact:true }).click();
  await page.getByRole('button',{ name:'Add task',exact:true }).click();
  await page.getByLabel('Title',{ exact:true }).fill('Prepare board review');
  await page.getByRole('button',{name:'Choose date',exact:true}).click();
  await page.getByRole('button',{name:'Next month',exact:true}).click();
  await page.getByRole('button',{name:/^\d{4}-\d{2}-01$/}).click();
  await page.getByLabel('New step',{ exact:true }).fill('Review budget');
  await page.getByRole('button',{ name:'Add step',exact:true }).click();
  await page.getByRole('button',{ name:'Save task',exact:true }).click();
  await expect(page.getByText('Prepare board review',{ exact:true })).toBeVisible();
  await page.getByRole('button',{ name:'Complete',exact:true }).click();
  await expect(page.getByText('Prepare board review',{ exact:true })).toHaveCount(0);
  await page.getByRole('button',{ name:'Undo last change',exact:true }).click();
  await expect(page.getByText('Prepare board review',{ exact:true })).toBeVisible();
  await page.reload(); await page.getByRole('button',{name:'Continue offline',exact:true}).click(); await page.getByRole('button',{ name:'Tasks',exact:true }).click();
  await expect(page.getByText('Prepare board review',{ exact:true })).toBeVisible();
  await page.getByRole('button',{ name:'Library',exact:true }).click(); await page.getByRole('button',{ name:'Notes',exact:true }).click();
  await page.getByLabel('New note',{ exact:true }).fill('Meeting decisions'); await page.getByRole('button',{ name:'Add',exact:true }).click();
  await expect(page.getByText('Meeting decisions',{ exact:true })).toBeVisible();
  await page.getByRole('button',{ name:'Habits',exact:true }).click();
  await page.getByLabel('New habit',{ exact:true }).fill('Daily planning'); await page.getByRole('button',{ name:'Add',exact:true }).click();
  await page.getByRole('button',{ name:'Check in today',exact:true }).click();
  await expect(page.getByRole('button',{ name:'Undo today',exact:true })).toBeVisible();
  await page.getByRole('button',{ name:'Commands',exact:true }).click();
  await page.getByLabel('Command',{ exact:true }).fill('Add call Ahmed tomorrow at 10:30');
  await page.getByRole('button',{ name:'Preview',exact:true }).click(); await page.getByRole('button',{ name:'Apply command',exact:true }).click();
  await page.getByRole('button',{ name:'Overview',exact:true }).click();
  await page.getByRole('button',{ name:'Start focus',exact:true }).click();
  await page.reload(); await page.getByRole('button',{name:'Continue offline',exact:true}).click(); await expect(page.getByRole('button',{ name:'Reset timer',exact:true })).toBeVisible();
  await page.getByRole('button',{ name:'العربية',exact:true }).click();
  await page.screenshot({ path:'mobile/.expo/preview-arabic.png' });
  await expect(page.getByText('وقت لما يهمك',{ exact:true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});
test('assistant previews suggestions, applies once, supports undo and preserves failed messages',async ({ page }) => {
  test.setTimeout(120000);
  await page.context().grantPermissions(['microphone']);
  await page.route('**/api/assistant/transcribe?*',async route => {
    // The recording travels as the raw request body, with its format and language in the query.
    expect(route.request().postDataBuffer()!.length).toBeGreaterThan(4);
    expect(new URL(route.request().url()).searchParams.get('format')).toMatch(/^(webm|m4a)$/);
    await route.fulfill({ json:{ text:'My recorded request' } });
  });
  await page.route('**/api/assistant/status',route => route.fulfill({ json:{ configured:true,model:'gpt-6-luna' } }));
  let fail = false;
  await page.route('**/api/assistant/chat',route => route.fulfill(fail ? { status:502,json:{ error:'Please try again.' } } : { json:{ reply:'Here is your proposed task.',actions:[{ type:'add_task',title:'AI planning task',due:null,time:null,targetId:null }] } }));
  await page.goto('/'); await page.getByRole('button',{name:'Continue offline',exact:true}).click(); await page.getByRole('button',{ name:'Account',exact:true }).click();
  await page.getByRole('button',{ name:'Register instead',exact:true }).click();
  await page.getByLabel('Name',{ exact:true }).fill('Assistant User');
  await page.getByLabel('Email',{ exact:true }).fill(`assistant-${Date.now()}@example.test`);
  await page.getByLabel('Password (10+ characters)',{ exact:true }).fill('long-password-123');
  await page.getByRole('button',{ name:'Create account',exact:true }).click(); await savedRecoveryCode(page);
  await expect(page.getByRole('button',{ name:'Sign out',exact:true })).toBeVisible();
  await page.getByRole('button',{ name:'Assistant',exact:true }).click();
  await page.getByRole('button',{ name:'Voice message',exact:true }).click();
  await expect(page.getByRole('button',{ name:'Stop recording',exact:true })).toBeVisible();
  await page.waitForTimeout(1200); // Capture actual simulated microphone frames before stopping.
  await page.getByRole('button',{ name:'Stop recording',exact:true }).click();
  await expect(page.getByLabel('Message your assistant',{ exact:true })).toHaveValue('My recorded request');
  await expect(page.getByText('Here is your proposed task.')).toHaveCount(0);
  await page.getByLabel('Message your assistant',{ exact:true }).fill('Add a planning task');
  await page.getByRole('button',{ name:'Send',exact:true }).click();
  await expect(page.getByText('Here is your proposed task.')).toBeVisible();
  const records = await page.evaluate(() => JSON.parse(localStorage.getItem('mypa_expo_v1') || '{}').scopes?.guest?.records || {});
  expect(Object.values(records).some((r:any) => r.title === 'AI planning task')).toBe(false);
  await page.screenshot({ path:'mobile/.expo/preview-assistant.png' });
  await page.getByRole('button',{ name:'Apply suggestion',exact:true }).click();
  await expect(page.getByRole('button',{ name:'Applied',exact:true })).toBeDisabled();
  await page.getByRole('button',{ name:'Tasks',exact:true }).click();
  await expect(page.getByText('AI planning task',{ exact:true })).toBeVisible();
  await page.screenshot({ path:'mobile/.expo/preview-tasks.png' });
  await page.getByRole('button',{ name:'Undo last change',exact:true }).click();
  await expect(page.getByText('AI planning task',{ exact:true })).toHaveCount(0);
  await page.getByRole('button',{ name:'Assistant',exact:true }).click(); fail = true;
  await page.getByLabel('Message your assistant',{ exact:true }).fill('Keep this request');
  await page.getByRole('button',{ name:'Send',exact:true }).click();
  await expect(page.getByText('Please try again.')).toBeVisible();
  await expect(page.getByLabel('Message your assistant',{ exact:true })).toHaveValue('Keep this request');
});
// Signs up a new account and opens Say a task, with the assistant answering through `chat`.
async function openVoiceTasks(page:Page, chat:(message:string) => object) {
  await page.context().grantPermissions(['microphone']);
  await page.route('**/api/assistant/status',route => route.fulfill({ json:{ configured:true,model:'gpt-6-luna' } }));
  await page.route('**/api/assistant/chat',route => route.fulfill({ json:chat(route.request().postDataJSON().message) }));
  await page.goto('/'); await page.getByRole('button',{name:'Continue offline',exact:true}).click(); await page.getByRole('button',{ name:'Account',exact:true }).click();
  await page.getByRole('button',{ name:'Register instead',exact:true }).click();
  await page.getByLabel('Name',{ exact:true }).fill('Live User');
  await page.getByLabel('Email',{ exact:true }).fill(`live-${Date.now()}-${Math.random().toString(36).slice(2)}@example.test`);
  await page.getByLabel('Password (10+ characters)',{ exact:true }).fill('long-password-123');
  await page.getByRole('button',{ name:'Create account',exact:true }).click(); await savedRecoveryCode(page);
  await expect(page.getByRole('button',{ name:'Sign out',exact:true })).toBeVisible();
  await page.getByRole('button',{ name:'Say a task',exact:true }).click();
}
test('live voice: words appear while speaking and are understood the moment recording stops, with no upload',async({page})=>{
  test.setTimeout(120000);
  // A scripted recognizer: each run "hears" the next phrase, word by word, like Chrome or Safari would.
  await page.addInitScript(()=>{
    const phrases=['ابعت العرض النهاردة','وكلم البنك بكرة'];let runs=0;
    class Recognition { onresult:any=null;onerror:any=null;onend:any=null;lang='';continuous=false;interimResults=false;
      start(){ const phrase=phrases[runs++]??'';(window as any).__lang=this.lang;const words=phrase.split(' ');
        words.forEach((_,i)=>setTimeout(()=>this.onresult?.({resultIndex:0,results:[Object.assign([{transcript:words.slice(0,i+1).join(' ')}],{isFinal:i===words.length-1})]}),150*(i+1))); }
      stop(){ setTimeout(()=>this.onend?.(),50); } abort(){ setTimeout(()=>this.onend?.(),0); } }
    (window as any).SpeechRecognition=Recognition;
  });
  let uploads=0; await page.route('**/api/assistant/transcribe?*',route=>{ uploads++; return route.fulfill({ json:{ text:'should not be used' } }); });
  let understood='';
  await openVoiceTasks(page,message=>{ understood=message; return { reply:'Two tasks.',actions:[
    { type:'add_task',title:'ابعت العرض',due:null,time:null,targetId:null,priority:1 },{ type:'add_task',title:'كلم البنك',due:null,time:null,targetId:null,priority:2 }] }; });
  await page.getByRole('button',{ name:'Start recording',exact:true }).click();
  // The words show up while speaking.
  await expect(page.getByLabel('Heard so far',{exact:true})).toHaveText('ابعت العرض النهاردة');
  // Pausing keeps them; continuing adds what is said next.
  await page.getByRole('button',{ name:'Pause',exact:true }).click();
  await page.getByRole('button',{ name:'Continue recording',exact:true }).click();
  await expect(page.getByLabel('Heard so far',{exact:true})).toHaveText('ابعت العرض النهاردة وكلم البنك بكرة');
  await page.getByRole('button',{ name:'Stop recording',exact:true }).click();
  await expect(page.getByRole('button',{ name:'Save all 2 tasks',exact:true })).toBeVisible();
  expect(understood).toBe('ابعت العرض النهاردة وكلم البنك بكرة');
  expect(uploads).toBe(0); // Nothing was uploaded or transcribed on the server.
  expect(await page.evaluate(()=>(window as any).__lang)).toBe('en-US'); // The app language picks the recognizer's language.
});
// A recognizer like Chrome's that takes a moment to stop: the last words arrive after Stop or Pause is pressed.
const slowRecognizer=()=>{
  const phrases=['ابعت العرض النهاردة','وكلم البنك'];let runs=0;
  class Recognition { onresult:any=null;onerror:any=null;onend:any=null;lang='';continuous=false;interimResults=false;phrase='';
    start(){ this.phrase=phrases[runs++]??'';const words=this.phrase.split(' ');
      words.slice(0,-1).forEach((_,i)=>setTimeout(()=>this.onresult?.({resultIndex:0,results:[Object.assign([{transcript:words.slice(0,i+1).join(' ')}],{isFinal:false})]}),100*(i+1))); }
    stop(){ setTimeout(()=>{ this.onresult?.({resultIndex:0,results:[Object.assign([{transcript:this.phrase}],{isFinal:true})]}); this.onend?.(); },400); }
    abort(){ setTimeout(()=>this.onend?.(),0); } }
  (window as any).SpeechRecognition=Recognition;
};
test('live voice: a quick double Stop sends once, and Pause then Stop keeps the last words',async({page})=>{
  test.setTimeout(120000);
  await page.addInitScript(slowRecognizer);
  const sent:string[]=[];
  await openVoiceTasks(page,message=>{ sent.push(message); return { reply:'One task.',actions:[{ type:'add_task',title:'ابعت العرض',due:null,time:null,targetId:null,priority:1 }] }; });
  // Double Stop: the second tap (or the time limit at the same moment) must not send the words a second time.
  await page.getByRole('button',{ name:'Start recording',exact:true }).click();
  await expect(page.getByLabel('Heard so far',{exact:true})).toHaveText('ابعت العرض');
  const stopButton=page.getByRole('button',{ name:'Stop recording',exact:true });
  await stopButton.click(); await stopButton.click({ force:true,timeout:300 }).catch(()=>{});
  await expect(page.getByRole('button',{ name:'Save this task',exact:true })).toBeVisible();
  expect(sent).toEqual(['ابعت العرض النهاردة']); // Once, with the last word that arrived after Stop.
  await page.getByRole('button',{ name:'Close',exact:true }).click();
  // Pause, then straight away "Stop and send": the words of the paused part arrive late, and are still sent.
  await page.getByRole('button',{ name:'Say a task',exact:true }).click();
  await page.getByRole('button',{ name:'Start recording',exact:true }).click();
  await expect(page.getByLabel('Heard so far',{exact:true})).toHaveText('وكلم');
  await page.getByRole('button',{ name:'Pause',exact:true }).click();
  await page.getByRole('button',{ name:'Stop and send',exact:true }).click();
  await expect.poll(()=>sent.length).toBe(2);
  expect(sent[1]).toBe('وكلم البنك');
});
test('live voice: words Chrome on Android repeats are not doubled',async({page})=>{
  await page.addInitScript(()=>{
    class Recognition { onresult:any=null;onerror:any=null;onend:any=null;lang='';continuous=false;interimResults=false;
      start(){ // Each result repeats the earlier words, as Chrome on Android does with continuous recognition.
        const r=(t:string)=>Object.assign([{transcript:t}],{isFinal:true});
        setTimeout(()=>this.onresult?.({resultIndex:0,results:[r('call'),r('call the'),r('call the bank')]}),100); }
      stop(){ setTimeout(()=>this.onend?.(),20); } abort(){ setTimeout(()=>this.onend?.(),0); } }
    (window as any).SpeechRecognition=Recognition;
  });
  let understood='';
  await openVoiceTasks(page,message=>{ understood=message; return { reply:'One.',actions:[{ type:'add_task',title:'Call the bank',due:null,time:null,targetId:null,priority:2 }] }; });
  await page.getByRole('button',{ name:'Start recording',exact:true }).click();
  await expect(page.getByLabel('Heard so far',{exact:true})).toHaveText('call the bank');
  await page.getByRole('button',{ name:'Stop recording',exact:true }).click();
  await expect.poll(()=>understood).toBe('call the bank');
});
test('live voice falls back to recording when the browser recognizer does not work',async({page})=>{
  test.setTimeout(120000);
  // Like Brave: the recognizer exists but always fails with a network error.
  await page.addInitScript(()=>{
    class Recognition { onresult:any=null;onerror:any=null;onend:any=null;lang='';continuous=false;interimResults=false;
      start(){ setTimeout(()=>{ this.onerror?.({error:'network'});this.onend?.(); },50); } stop(){} abort(){} }
    (window as any).webkitSpeechRecognition=Recognition;
  });
  let uploads=0; await page.route('**/api/assistant/transcribe?*',route=>{ uploads++; return route.fulfill({ json:{ text:'Call the bank' } }); });
  await openVoiceTasks(page,()=>({ reply:'One task.',actions:[{ type:'add_task',title:'Call the bank',due:null,time:null,targetId:null,priority:2 }] }));
  await page.getByRole('button',{ name:'Start recording',exact:true }).click();
  await expect(page.getByRole('button',{ name:'Stop recording',exact:true })).toBeVisible(); // Now recording instead.
  await page.waitForTimeout(1200);
  await page.getByRole('button',{ name:'Stop recording',exact:true }).click();
  await expect(page.getByRole('button',{ name:'Save this task',exact:true })).toBeVisible();
  expect(uploads).toBe(1);
});
test('a recognizer that ends at once without hearing anything is treated as broken: it records instead of "nothing heard"',async({page})=>{
  // Like a phone whose speech service is off: every run ends straight away, with no error.
  await page.addInitScript(()=>{
    class Recognition { onresult:any=null;onerror:any=null;onend:any=null;lang='';continuous=false;interimResults=false;
      start(){ setTimeout(()=>this.onend?.(),30); } stop(){} abort(){} }
    (window as any).webkitSpeechRecognition=Recognition;
  });
  let uploads=0; await page.route('**/api/assistant/transcribe?*',route=>{ uploads++; return route.fulfill({ json:{ text:'Call the bank' } }); });
  await openVoiceTasks(page,()=>({ reply:'One task.',actions:[{ type:'add_task',title:'Call the bank',due:null,time:null,targetId:null,priority:2 }] }));
  await page.getByRole('button',{ name:'Start recording',exact:true }).click();
  await expect(page.getByRole('button',{ name:'Stop recording',exact:true })).toBeVisible();
  await page.waitForTimeout(1200);
  await expect(page.getByText('Nothing was heard. Please try again.',{exact:true})).toHaveCount(0);
  await page.getByRole('button',{ name:'Stop recording',exact:true }).click();
  await expect(page.getByRole('button',{ name:'Save this task',exact:true })).toBeVisible();
  expect(uploads).toBe(1);
});
test.describe('on a phone browser',()=>{
  test.use({ userAgent:'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36', hasTouch:true, isMobile:true });
  test('voice records and is transcribed on the server, without the phone\'s own recognizer',async({page})=>{
    await page.addInitScript(()=>{
      (window as any).recognizerStarts=0;
      class Recognition { onresult:any=null;onerror:any=null;onend:any=null;lang='';continuous=false;interimResults=false;
        start(){ (window as any).recognizerStarts++; } stop(){} abort(){} }
      (window as any).webkitSpeechRecognition=Recognition;
    });
    let uploads=0; await page.route('**/api/assistant/transcribe?*',route=>{ uploads++; return route.fulfill({ json:{ text:'كلم البنك بكرة' } }); });
    await openVoiceTasks(page,()=>({ reply:'One task.',actions:[{ type:'add_task',title:'كلم البنك',due:null,time:null,targetId:null,priority:2 }] }));
    await page.getByRole('button',{ name:'Start recording',exact:true }).click();
    await expect(page.getByRole('button',{ name:'Stop recording',exact:true })).toBeVisible();
    await page.waitForTimeout(1200);
    await page.getByRole('button',{ name:'Stop recording',exact:true }).click();
    await expect(page.getByRole('button',{ name:'Save this task',exact:true })).toBeVisible();
    expect(uploads).toBe(1);
    expect(await page.evaluate(()=>(window as any).recognizerStarts)).toBe(0);
  });
  test('a busy or blocked microphone gets its real explanation',async({page})=>{
    await page.addInitScript(()=>{
      const errors=['NotReadableError','NotAllowedError']; let n=0;
      navigator.mediaDevices.getUserMedia=async()=>{ throw new DOMException('mic', errors[Math.min(n++,1)]!); };
    });
    await openVoiceTasks(page,()=>({ reply:'',actions:[] }));
    await page.getByRole('button',{ name:'Start recording',exact:true }).click();
    await expect(page.getByText(/^The microphone is busy: another app or a call is using it\./)).toBeVisible();
    await page.getByRole('button',{ name:'Start recording',exact:true }).click();
    await expect(page.getByText(/^My PA is not allowed to use the microphone\. Allow it in the browser/)).toBeVisible();
  });
});
test('Expo account sync isolates device records and imports explicitly',async ({ page }) => {
  await page.goto('/'); await page.getByRole('button',{name:'Continue offline',exact:true}).click(); await page.getByRole('button',{ name:'Library',exact:true }).click(); await page.getByRole('button',{ name:'Notes',exact:true }).click();
  await page.getByLabel('New note',{ exact:true }).fill('Device note'); await page.getByRole('button',{ name:'Add',exact:true }).click();
  await page.getByRole('button',{ name:'Account',exact:true }).click();
  await page.getByRole('button',{ name:'Register instead',exact:true }).click();
  await page.getByLabel('Name',{ exact:true }).fill('Expo User');
  await page.getByLabel('Email',{ exact:true }).fill(`expo-${Date.now()}@example.test`);
  await page.getByLabel('Password (10+ characters)',{ exact:true }).fill('long-password-123');
  await page.getByRole('button',{ name:'Create account',exact:true }).click(); await savedRecoveryCode(page);
  await expect(page.getByRole('button',{name:'Personal',exact:true})).toBeVisible();
  await expect(page.getByText('AI and voice this month: 0 of 60',{exact:true})).toBeVisible(); // New accounts start on Free.
  await expect(page.getByText('Creating a team needs the Team plan. You can still join a team with an invitation code.',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Sync now',exact:true})).toHaveCount(0);
  await page.screenshot({ path:'mobile/.expo/preview-account-plan.png',fullPage:true });
  await page.getByRole('button',{ name:'Library',exact:true }).click(); await page.getByRole('button',{ name:'Notes',exact:true }).click(); await expect(page.getByText('Device note',{ exact:true })).toHaveCount(0);
  await page.getByRole('button',{ name:'Account',exact:true }).click(); await page.getByRole('button',{ name:'Copy them here',exact:true }).click();
  await expect(page.getByRole('button',{ name:'Copy them here',exact:true })).toHaveCount(0); // Shown only while there is something to copy.
  await expect(page.getByText('Synced',{ exact:true }).first()).toBeVisible();
  await page.getByRole('button',{ name:'Sign out',exact:true }).click(); await page.getByRole('button',{name:'Continue offline',exact:true}).click();
  await page.getByRole('button',{ name:'Library',exact:true }).click(); await page.getByRole('button',{ name:'Notes',exact:true }).click(); await expect(page.getByText('Device note',{ exact:true })).toBeVisible();
});
test('one recording becomes several reviewed tasks in the right matrix boxes',async ({ page }) => {
  test.setTimeout(120000);
  await page.context().grantPermissions(['microphone']);
  await page.route('**/api/assistant/transcribe?*',route => route.fulfill({ json:{ text:'ابعت عرض اتصالات النهاردة وتابع مع هشام الأربع واحجز الطيران وكلم البنك' } }));
  await page.route('**/api/assistant/status',route => route.fulfill({ json:{ configured:true,model:'gpt-6-luna' } }));
  let intent = '';
  await page.route('**/api/assistant/chat',route => { intent = route.request().postDataJSON().intent; return route.fulfill({ json:{ reply:'I found 4 tasks.',actions:[
    { type:'add_task',title:'Send Etisalat offer',due:null,time:null,targetId:null,priority:1 },
    { type:'add_task',title:'متابعة مع هشام',due:null,time:null,targetId:null,priority:2 },
    { type:'add_task',title:'احجز الطيران',due:null,time:null,targetId:null,priority:3 },
    { type:'add_task',title:'Call the bank',due:null,time:null,targetId:null,priority:4 }] } }); });
  await page.goto('/'); await page.getByRole('button',{name:'Continue offline',exact:true}).click(); await page.getByRole('button',{ name:'Account',exact:true }).click();
  await page.getByRole('button',{ name:'Register instead',exact:true }).click();
  await page.getByLabel('Name',{ exact:true }).fill('Voice User');
  await page.getByLabel('Email',{ exact:true }).fill(`voice-${Date.now()}@example.test`);
  await page.getByLabel('Password (10+ characters)',{ exact:true }).fill('long-password-123');
  await page.getByRole('button',{ name:'Create account',exact:true }).click(); await savedRecoveryCode(page);
  await expect(page.getByRole('button',{ name:'Sign out',exact:true })).toBeVisible();
  await page.getByRole('button',{ name:'Say a task',exact:true }).click();
  await page.getByRole('button',{ name:'Start recording',exact:true }).click();
  await expect(page.getByRole('button',{ name:'Stop recording',exact:true })).toBeVisible();
  await page.waitForTimeout(1200);
  await page.getByRole('button',{ name:'Stop recording',exact:true }).click();
  await expect(page.getByRole('button',{ name:'Save all 4 tasks',exact:true })).toBeVisible();
  expect(intent).toBe('tasks');
  await page.screenshot({ path:'mobile/.expo/preview-voice-tasks.png',fullPage:true });
  await page.getByRole('button',{ name:'Remove',exact:true }).last().click();
  await page.getByRole('button',{ name:'Save all 3 tasks',exact:true }).click();
  await page.getByRole('button',{ name:'Tasks',exact:true }).click();
  for (const title of ['Send Etisalat offer','متابعة مع هشام','احجز الطيران']) await expect(page.getByText(title,{ exact:true })).toBeVisible();
  await expect(page.getByText('Call the bank',{ exact:true })).toHaveCount(0);
  await page.screenshot({ path:'mobile/.expo/preview-board.png' });
  await page.getByRole('button',{ name:'Undo last change',exact:true }).click();
  await expect(page.getByText('Send Etisalat offer',{ exact:true })).toHaveCount(0);
});
test('naming the assistant at sign-up shows My PA Sara and survives signing in again',async ({ page }) => {
  let sentName = '';
  await page.route('**/api/assistant/status',route => route.fulfill({ json:{ configured:true,model:'gpt-6-luna' } }));
  await page.route('**/api/assistant/chat',route => { sentName = route.request().postDataJSON().assistantName ?? ''; return route.fulfill({ json:{ reply:"Hi, I'm Sara.",actions:[] } }); });
  const email = `sara-${Date.now()}@example.test`;
  await page.addInitScript(()=>localStorage.removeItem('mypa_expo_v1'));
  await page.goto('/'); await page.getByRole('button',{name:'English',exact:true}).click();
  await page.getByRole('button',{name:'Register instead',exact:true}).click();
  await page.getByLabel('Name',{exact:true}).fill('Mohamed');
  await page.getByRole('button',{name:'Sara',exact:true}).click();
  await expect(page.getByText('Your assistant will appear as')).toBeVisible();
  await page.getByLabel('Email',{exact:true}).fill(email);
  await page.getByLabel('Password (10+ characters)',{exact:true}).fill('long-password-123');
  await page.getByRole('button',{name:'Create account',exact:true}).click(); await savedRecoveryCode(page);
  await expect(page.getByLabel('My PA Sara',{exact:true})).toBeVisible();
  await page.screenshot({ path:'mobile/.expo/preview-named-assistant.png' });
  await page.getByRole('button',{name:'Account',exact:true}).click();
  await expect(page.getByLabel('Name your assistant',{exact:true})).toHaveValue('Sara');
  await page.getByRole('button',{name:'Assistant',exact:true}).click();
  await expect(page.getByText("Hi, I'm Sara",{exact:true})).toBeVisible();
  await page.getByLabel('Message your assistant',{exact:true}).fill('Who are you?');
  await page.getByRole('button',{name:'Send',exact:true}).click();
  await expect(page.getByText("Hi, I'm Sara.",{exact:true})).toBeVisible();
  expect(sentName).toBe('Sara');
  await page.getByRole('button',{name:'Account',exact:true}).click();
  await page.getByRole('button',{name:'Sign out',exact:true}).click();
  await expect(page.getByLabel('My PA',{exact:true}).first()).toBeVisible();
  await expect(page.getByLabel('My PA Sara',{exact:true})).toHaveCount(0);
  await page.getByLabel('Email',{exact:true}).fill(email);
  await page.getByLabel('Password (10+ characters)',{exact:true}).fill('long-password-123');
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  await expect(page.getByLabel('My PA Sara',{exact:true})).toBeVisible();
});
test('the app asks for a new PIN once, then locks again and accepts only that PIN',async({page})=>{
  await page.addInitScript(()=>{if(!sessionStorage.getItem('lock_test')){sessionStorage.setItem('lock_test','1');localStorage.removeItem('mypa_pin');}sessionStorage.removeItem('mypa_unlocked_at');});
  const type=async(page:Page,pin:string)=>{for(const d of pin)await page.getByRole('button',{name:d,exact:true}).click();};
  await page.goto('/');await expect(page.getByText('Secure your assistant',{exact:true})).toBeVisible();
  await type(page,'1234');await expect(page.getByText('Enter the PIN again',{exact:true})).toBeVisible();
  await type(page,'1234');await expect(page.getByText('Continue offline',{exact:true})).toBeVisible();
  // In the browser the PIN is stored as a slow PBKDF2 hash, not a quick one that could be reversed instantly.
  await expect.poll(()=>page.evaluate(()=>localStorage.getItem('mypa_pin'))).toMatch(/^pbkdf2\$300000\$[0-9a-f]{32}\$[0-9a-f]{64}$/); // Slow on purpose.
  await page.reload();await expect(page.getByText('Enter your PIN',{exact:true})).toBeVisible();
  await type(page,'9999');await expect(page.getByText('Wrong PIN',{exact:true})).toBeVisible();
  await type(page,'1234');await expect(page.getByText('Continue offline',{exact:true})).toBeVisible();
});
test('wrong PINs make the keypad wait, longer each time, and reloading does not reset it',async({page})=>{
  await page.addInitScript(()=>sessionStorage.removeItem('mypa_unlocked_at')); // Locked, with the PIN 1234 from beforeEach.
  const type=async(pin:string)=>{for(const d of pin)await page.getByRole('button',{name:d,exact:true}).click();};
  await page.goto('/');await expect(page.getByText('Enter your PIN',{exact:true})).toBeVisible();
  for(let i=0;i<4;i++){await type('9999');await expect(page.getByText('Wrong PIN',{exact:true})).toBeVisible();}
  await type('9999');await expect(page.getByText(/^Too many tries\. Wait (29|30) seconds\.$/)).toBeVisible();
  // Reloading the page used to start the count over; now the wait is still there.
  await page.reload();await expect(page.getByText(/^Too many tries\. Wait \d+ seconds\.$/)).toBeVisible();
  // Once the wait is over, the next wrong PIN waits twice as long.
  await page.evaluate(()=>{const t=JSON.parse(localStorage.getItem('mypa_pin_tries')!);localStorage.setItem('mypa_pin_tries',JSON.stringify({...t,waitUntil:0}));});
  await page.reload();await type('9999');await expect(page.getByText(/^Too many tries\. Wait (59|60) seconds\.$/)).toBeVisible();
  // The right PIN, after the wait, opens the app, clears the count, and replaces the old quick hash with the slow one.
  await page.evaluate(()=>{const t=JSON.parse(localStorage.getItem('mypa_pin_tries')!);localStorage.setItem('mypa_pin_tries',JSON.stringify({...t,waitUntil:0}));});
  await page.reload();await type('1234');await expect(page.getByText('Continue offline',{exact:true})).toBeVisible();
  await expect.poll(()=>page.evaluate(()=>localStorage.getItem('mypa_pin'))).toMatch(/^pbkdf2\$300000\$/);
  await expect.poll(()=>page.evaluate(()=>localStorage.getItem('mypa_pin_tries'))).toBeNull();
});
test('"Lock now" cannot be skipped by reloading the page',async({page})=>{
  // Every test page normally starts "recently unlocked"; after the reload here, keep whatever the app itself left.
  await page.addInitScript(()=>{if(sessionStorage.getItem('keep_real')){const v=sessionStorage.getItem('real_unlocked');if(v)sessionStorage.setItem('mypa_unlocked_at',v);else sessionStorage.removeItem('mypa_unlocked_at');}});
  await page.goto('/');await page.getByRole('button',{name:'Continue offline',exact:true}).click();
  await page.getByRole('button',{name:'Account',exact:true}).click();
  await page.getByRole('button',{name:'Lock now',exact:true}).click();
  await expect(page.getByText('Enter your PIN',{exact:true})).toBeVisible();
  await page.evaluate(()=>{sessionStorage.setItem('keep_real','1');const v=sessionStorage.getItem('mypa_unlocked_at');if(v)sessionStorage.setItem('real_unlocked',v);});
  await page.reload();
  await expect(page.getByText('Enter your PIN',{exact:true})).toBeVisible();
});
async function registerVoiceUser(page:Page,prefix:string){
  await page.goto('/'); await page.getByRole('button',{name:'Continue offline',exact:true}).click(); await page.getByRole('button',{ name:'Account',exact:true }).click();
  await page.getByRole('button',{ name:'Register instead',exact:true }).click();
  await page.getByLabel('Name',{ exact:true }).fill('Kept User');
  await page.getByLabel('Email',{ exact:true }).fill(`${prefix}-${Date.now()}@example.test`);
  await page.getByLabel('Password (10+ characters)',{ exact:true }).fill('long-password-123');
  await page.getByRole('button',{ name:'Create account',exact:true }).click(); await savedRecoveryCode(page);
  await expect(page.getByRole('button',{ name:'Sign out',exact:true })).toBeVisible();
}
test('signing in once is remembered after the page reloads, in a cookie that page scripts cannot read',async({page})=>{
  await registerVoiceUser(page,'once');
  // The sign-in is an HttpOnly cookie: not in browser storage, not visible to scripts on the page.
  const session=async()=>(await page.context().cookies()).find(c=>c.name==='mypa_session');
  expect((await session())?.httpOnly).toBe(true);
  expect((await session())?.sameSite).toBe('Strict');
  expect(await page.evaluate(()=>document.cookie)).not.toContain('mypa_session');
  expect(await page.evaluate(()=>localStorage.getItem('mypa_session'))).not.toMatch(/token/);
  await page.reload();
  await page.getByRole('button',{ name:'Account',exact:true }).click();
  await expect(page.getByRole('button',{ name:'Sign out',exact:true })).toBeVisible();
  await expect(page.getByText('Welcome back',{exact:true})).toHaveCount(0);
  // Signing out ends it on the server and removes the cookie.
  await page.getByRole('button',{ name:'Sign out',exact:true }).click();
  await expect(page.getByText('Welcome back',{exact:true})).toBeVisible();
  expect(await session()).toBeUndefined();
});
test('signing out in one tab signs the other open tabs out too',async({page,context})=>{
  await registerVoiceUser(page,'twotabs');
  const other=await context.newPage();
  await other.addInitScript(()=>sessionStorage.setItem('mypa_unlocked_at',String(Date.now())));
  await other.goto('/'); await other.getByRole('button',{name:'Account',exact:true}).click();
  await expect(other.getByRole('button',{name:'Sign out',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Sign out',exact:true}).click();
  // The other tab starts over on the sign-in page instead of acting on the shared cookie.
  await expect(other.getByText('Welcome back',{exact:true})).toBeVisible();
  await other.close();
});
test('a note the server refuses is not uploaded again on every sync, only once it is edited',async({page})=>{
  const uploads:string[]=[];
  // The server refuses one note; every sync request is recorded.
  await page.route('**/api/workspaces/*/sync',async route=>{
    const body=route.request().postDataJSON() as { mutations:{ id:string; data:{ text?:string }|null }[] };
    uploads.push(...body.mutations.map(m=>m.data?.text??''));
    const refused=body.mutations.filter(m=>m.data?.text?.startsWith('Refuse me'));
    const response=await route.fetch({ postData:JSON.stringify({ mutations:body.mutations.filter(m=>!refused.includes(m)) }) });
    const json=await response.json();
    await route.fulfill({ response,json:{ ...json,invalid:refused.map(m=>({ id:m.id,error:'Record is too large.' })) } });
  });
  await registerVoiceUser(page,'refused');
  await page.getByRole('button',{name:'Library',exact:true}).click(); await page.getByRole('button',{name:'Notes',exact:true}).click();
  const add=async(text:string)=>{ await page.getByLabel('New note',{exact:true}).fill(text); await page.getByRole('button',{name:'Add',exact:true}).click(); };
  await add('Refuse me please');
  await expect.poll(()=>uploads.filter(t=>t==='Refuse me please').length).toBe(1);
  await expect(page.getByText(/could not be saved to your account/)).toBeVisible();
  // Two more changes make two more syncs; the refused note, unchanged, is not sent again.
  await add('Second note'); await expect.poll(()=>uploads.includes('Second note')).toBe(true);
  await add('Third note'); await expect.poll(()=>uploads.includes('Third note')).toBe(true);
  expect(uploads.filter(t=>t==='Refuse me please').length).toBe(1);
  await expect(page.getByText('Refuse me please',{exact:true})).toBeVisible(); // Still kept on the device.
});
test('a sign-in saved as a token before cookies moves into the cookie, without signing anyone out',async({page})=>{
  const email=`moved-${Date.now()}@example.test`;
  const saved=await(await page.request.post('http://127.0.0.1:3012/api/auth/register',{data:{email,name:'Moved',password:'long-password-123'}})).json();
  expect(saved.token).toMatch(/^[\w-]{43}$/);
  await page.addInitScript(value=>{if(!sessionStorage.getItem('moved')){sessionStorage.setItem('moved','1');localStorage.setItem('mypa_session',value);}},JSON.stringify(saved));
  await page.goto('/');
  await page.getByRole('button',{ name:'Account',exact:true }).click();
  await expect(page.getByRole('button',{ name:'Sign out',exact:true })).toBeVisible(); // Still signed in …
  await expect.poll(()=>page.evaluate(()=>localStorage.getItem('mypa_session'))).not.toMatch(/token/); // … with the token gone from storage …
  expect((await page.context().cookies()).find(c=>c.name==='mypa_session')?.httpOnly).toBe(true); // … and in the cookie instead.
  await page.reload();await page.getByRole('button',{ name:'Account',exact:true }).click();
  await expect(page.getByRole('button',{ name:'Sign out',exact:true })).toBeVisible();
});
test('the website is served with a strict Content-Security-Policy',async({page})=>{
  const response=await page.goto('/');
  const csp=response!.headers()['content-security-policy']??'';
  for(const rule of ["script-src 'self'","connect-src 'self' blob:","frame-ancestors 'none'","object-src 'none'"]) expect(csp).toContain(rule);
  expect(response!.headers()['x-frame-options']).toBe('DENY');
  // A script from anywhere else is refused by the browser.
  const ran=await page.evaluate(()=>new Promise<boolean>(done=>{const s=document.createElement('script');s.src='https://example.com/injected.js';s.onload=()=>done(true);s.onerror=()=>done(false);document.head.appendChild(s);}));
  expect(ran).toBe(false);
  blocked.set(page,[]); // That refusal was the point of this test.
});
test('leaving the app while recording keeps the recording, and unsaved tasks survive closing the screen',async({page})=>{
  test.setTimeout(120000);
  await page.context().grantPermissions(['microphone']);
  let uploads = 0;
  await page.route('**/api/assistant/transcribe?*',route => ++uploads === 1 ? route.fulfill({ status:503,json:{ error:'Transcription is busy. Try again.' } }) : route.fulfill({ json:{ text:'Call the dentist tomorrow' } }));
  await page.route('**/api/assistant/status',route => route.fulfill({ json:{ configured:true,model:'gpt-6-luna' } }));
  await page.route('**/api/assistant/chat',route => route.fulfill({ json:{ reply:'I found 1 task.',actions:[{ type:'add_task',title:'Call the dentist',due:null,time:null,targetId:null,priority:2 }] } }));
  await registerVoiceUser(page,'kept');
  const visibility=(state:'hidden'|'visible')=>page.evaluate(value=>{Object.defineProperty(document,'visibilityState',{value,configurable:true});document.dispatchEvent(new Event('visibilitychange'));},state);
  await page.getByRole('button',{ name:'Say a task',exact:true }).click();
  await page.getByRole('button',{ name:'Start recording',exact:true }).click();
  await expect(page.getByRole('button',{ name:'Stop recording',exact:true })).toBeVisible();
  await page.waitForTimeout(1200);
  await visibility('hidden'); await page.waitForTimeout(500); await visibility('visible'); // The phone screen turns off and on.
  // Locking the screen pauses the recording instead of ending it; the user continues where they stopped.
  await expect(page.getByText(/^Paused · \d+ \/ 120 sec$/)).toBeVisible();
  expect(uploads).toBe(0);
  await page.getByRole('button',{ name:'Continue recording',exact:true }).click();
  await expect(page.getByRole('button',{ name:'Pause',exact:true })).toBeVisible();
  await page.waitForTimeout(800);
  await page.getByRole('button',{ name:'Pause',exact:true }).click(); // Pausing by hand works the same way.
  await page.getByRole('button',{ name:'Stop and send',exact:true }).click();
  await expect(page.getByText('Transcription is busy. Try again.',{exact:true})).toBeVisible();
  await expect(page.getByText('Your last recording is saved but not turned into text yet.',{exact:true})).toBeVisible();
  await page.getByRole('button',{ name:'Try again',exact:true }).click();
  await expect(page.getByRole('button',{ name:'Save this task',exact:true })).toBeVisible();
  expect(uploads).toBe(2);
  await page.getByRole('button',{ name:'Close',exact:true }).click();
  await page.getByRole('button',{ name:'Say a task',exact:true }).click();
  await expect(page.getByText('Your unsaved tasks from last time are back.',{exact:true})).toBeVisible();
  await page.getByRole('button',{ name:'Save this task',exact:true }).click();
  await page.getByRole('button',{ name:'Tasks',exact:true }).click();
  await expect(page.getByText('Call the dentist',{ exact:true })).toBeVisible();
  await page.getByRole('button',{ name:'Say a task',exact:true }).first().click();
  await expect(page.getByText('Your unsaved tasks from last time are back.',{exact:true})).toHaveCount(0);
});
test('opening the old address carries this device\'s old items and PIN to the new address',async({page})=>{
  const { readFileSync } = await import('node:fs');
  const oldPin='test:'+createHash('sha256').update('test:2468').digest('hex');
  // The old address, with what its storage held from the first web app (mk_items) and the Expo site (mypa_expo_v1).
  await page.addInitScript(pin=>{ if(location.hostname!=='adeltaha123.github.io') return;
    localStorage.setItem('mk_items',JSON.stringify([['task_old',{kind:'task',title:'Old first-app task',q:1,done:false,items:[]}],['voice_old',{kind:'voice',text:'Old voice transcript'}],['sample',{kind:'task',title:'Sample',example:true}],['settings',{kind:'settings',pinHash:'x'}]]));
    localStorage.setItem('mypa_expo_v1',JSON.stringify({scopes:{guest:{records:{note_old:{id:'note_old',kind:'note',type:'note',text:'Old offline note'}},baseline:{},conflicts:[]}},language:'en',focusEnd:null}));
    localStorage.setItem('mypa_pin',pin); },oldPin);
  await page.route('https://adeltaha123.github.io/**',route=>route.fulfill({ contentType:'text/html', body:readFileSync('deploy/github-pages/index.html','utf8') }));
  await page.route('https://mypa-api.mohamed-tamer.workers.dev/**',route=>route.fulfill({ contentType:'text/html', body:'new address' }));
  await page.goto('https://adeltaha123.github.io/Adel-Taha/');
  // The #fragment is never part of a network request, so it is read from the address bar after forwarding.
  await page.waitForURL(/^https:\/\/mypa-api\.mohamed-tamer\.workers\.dev\/#transfer=/);
  const forwarded=page.url();
  // The new app, opened with what the old address handed over. This browser has no PIN yet, so the old one applies.
  await page.addInitScript(()=>{ if(location.port==='5188'&&!sessionStorage.getItem('transfer_test')){ sessionStorage.setItem('transfer_test','1'); localStorage.removeItem('mypa_pin'); sessionStorage.removeItem('mypa_unlocked_at'); } });
  await page.goto('/'+new URL(forwarded).hash,{ referer:'https://adeltaha123.github.io/' }); // As forwarded by the old page.
  await expect(page.getByText('Enter your PIN',{exact:true})).toBeVisible();
  for(const d of '2468') await page.getByRole('button',{name:d,exact:true}).click();
  await expect(page.getByText(/^3 item\(s\) from the old My PA address are here/)).toBeVisible();
  expect(new URL(page.url()).hash).toBe(''); // The data leaves the address bar once it is stored.
  await page.getByRole('button',{name:'Continue offline',exact:true}).click();
  await page.getByRole('button',{name:'Tasks',exact:true}).click();
  await expect(page.getByText('Old first-app task',{exact:true})).toBeVisible();
  await expect(page.getByText('Sample',{exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'Library',exact:true}).click();await page.getByRole('button',{name:'Notes',exact:true}).click();
  await expect(page.getByText('Old offline note',{exact:true})).toBeVisible();
  await expect(page.getByText('Old voice transcript',{exact:true})).toBeVisible();
});
test('a #transfer link that did not come from the old address is ignored: no planted items, no planted PIN',async({page})=>{
  const planted='planted:'+createHash('sha256').update('planted:0000').digest('hex');
  const payload={ v:1, guest:{ evil:{ id:'evil', kind:'task', title:'Call this number now', q:1, done:false, items:[] } }, legacy:[], pin:planted, language:'en' };
  const link='#transfer=j'+Buffer.from(JSON.stringify(payload)).toString('base64url');
  await page.addInitScript(()=>{ localStorage.removeItem('mypa_pin'); sessionStorage.removeItem('mypa_unlocked_at'); }); // A browser with no PIN yet.
  await page.goto('/'+link); // Opened from a message or another site: no referrer from the old address.
  await expect(page.getByText(/^Choose a 4-digit PIN/).first()).toBeVisible(); // The person sets their own PIN; none was planted.
  expect(new URL(page.url()).hash).toBe(''); // The link's data does not stay in the address bar either.
  expect(await page.evaluate(()=>localStorage.getItem('mypa_pin'))).toBeNull();
  expect(await page.evaluate(()=>localStorage.getItem('mypa_expo_v1'))).not.toContain('Call this number now');
});
test('two open tabs of the website do not erase each other\'s changes',async({page,context})=>{
  await page.goto('/'); await page.getByRole('button',{name:'Continue offline',exact:true}).click();
  // A second tab opened now holds the same data in memory.
  const other=await context.newPage();
  await other.addInitScript(()=>sessionStorage.setItem('mypa_unlocked_at',String(Date.now())));
  await other.goto('/'); await other.getByRole('button',{name:'Continue offline',exact:true}).click();
  // The first tab adds a note; then the second tab, which had not seen it, adds a task.
  await page.getByRole('button',{name:'Library',exact:true}).click(); await page.getByRole('button',{name:'Notes',exact:true}).click();
  await page.getByLabel('New note',{exact:true}).fill('Note from tab one'); await page.getByRole('button',{name:'Add',exact:true}).click();
  await expect(page.getByText('Note from tab one',{exact:true})).toBeVisible();
  await other.getByRole('button',{name:'Tasks',exact:true}).click();
  await other.getByLabel('Quick add a task',{exact:true}).fill('Task from tab two'); await other.getByLabel('Quick add a task',{exact:true}).press('Enter');
  await expect(other.getByText('Task from tab two',{exact:true})).toBeVisible();
  // Saved data keeps both, and each tab shows the other's change without reloading.
  const stored=await page.evaluate(()=>localStorage.getItem('mypa_expo_v1'));
  expect(stored).toContain('Note from tab one'); expect(stored).toContain('Task from tab two');
  await page.getByRole('button',{name:'Tasks',exact:true}).click(); await expect(page.getByText('Task from tab two',{exact:true})).toBeVisible();
  await other.getByRole('button',{name:'Library',exact:true}).click(); await other.getByRole('button',{name:'Notes',exact:true}).click();
  await expect(other.getByText('Note from tab one',{exact:true})).toBeVisible();
  await other.close();
});
test('two tabs saving at the same moment keep both changes, even before either hears of the other',async({page,context})=>{
  await page.goto('/'); await page.getByRole('button',{name:'Continue offline',exact:true}).click();
  // The second tab does not get the browser's "another tab saved" event, as when both save in the same instant.
  const other=await context.newPage();
  await other.addInitScript(()=>{ sessionStorage.setItem('mypa_unlocked_at',String(Date.now())); window.addEventListener('storage',e=>e.stopImmediatePropagation(),true); });
  await other.goto('/'); await other.getByRole('button',{name:'Continue offline',exact:true}).click();
  await page.getByRole('button',{name:'Library',exact:true}).click(); await page.getByRole('button',{name:'Notes',exact:true}).click();
  await page.getByLabel('New note',{exact:true}).fill('Unheard note'); await page.getByRole('button',{name:'Add',exact:true}).click();
  await expect(page.getByText('Unheard note',{exact:true})).toBeVisible();
  await other.getByRole('button',{name:'Tasks',exact:true}).click();
  await other.getByLabel('Quick add a task',{exact:true}).fill('Unheard task'); await other.getByLabel('Quick add a task',{exact:true}).press('Enter');
  await expect(other.getByText('Unheard task',{exact:true})).toBeVisible();
  // The second tab's save found the first tab's note in storage and kept it, and now shows it too.
  await expect.poll(()=>page.evaluate(()=>localStorage.getItem('mypa_expo_v1'))).toContain('Unheard task');
  expect(await page.evaluate(()=>localStorage.getItem('mypa_expo_v1'))).toContain('Unheard note');
  await other.getByRole('button',{name:'Library',exact:true}).click(); await other.getByRole('button',{name:'Notes',exact:true}).click();
  await expect(other.getByText('Unheard note',{exact:true})).toBeVisible();
  await other.close();
});
test('deleting the account needs the password, then removes it and its copy on this device',async({page})=>{
  await registerVoiceUser(page,'delete');
  const email=await page.getByText(/^delete-\d+@example\.test$/).textContent();
  // The account's workspaces as kept on this device (beside "guest", the data made without an account).
  const accountCopies=()=>page.evaluate(()=>Object.keys(JSON.parse(localStorage.getItem('mypa_expo_v1')??'{"scopes":{}}').scopes).filter(k=>k!=='guest').length);
  await expect.poll(accountCopies).toBeGreaterThan(0);
  await page.getByRole('button',{name:'Delete account',exact:true}).click();
  await expect(page.getByText('Delete your account?',{exact:true})).toBeVisible();
  const confirm=page.getByRole('button',{name:'Delete my account forever',exact:true});
  await expect(confirm).toBeDisabled();
  await page.getByLabel('Your password',{exact:true}).fill('wrong-password-1'); await confirm.click();
  await expect(page.getByText('The password is not correct.',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Sign out',exact:true})).toBeVisible(); // Still signed in.
  await page.getByLabel('Your password',{exact:true}).fill('long-password-123'); await confirm.click();
  await expect(page.getByText('Welcome back',{exact:true})).toBeVisible();
  await expect.poll(accountCopies).toBe(0);
  const login=await page.request.post('/api/auth/login',{data:{email,password:'long-password-123'}});
  expect(login.status()).toBe(401);
});
test('the super admin panel lists accounts, creates a promo code, and the discount reaches the user',async({page})=>{
  test.setTimeout(120000);
  const email=`boss-${Date.now()}@example.test`, admin={ Authorization:'Bearer expo-test-admin-token-0123456789abcdef' };
  await registerVoiceUser(page,'boss');
  await expect(page.getByRole('button',{name:'Super admin panel',exact:true})).toHaveCount(0); // Ordinary accounts do not see it.
  // Make this account a super admin with the server's admin token, as the owner would once.
  const me=(await page.request.get('http://127.0.0.1:3012/api/admin/users?q=boss-',{ headers:admin })).json();
  const id=(await me).sort((a:{created:number},b:{created:number})=>b.created-a.created)[0].id;
  expect((await page.request.post(`http://127.0.0.1:3012/api/admin/users/${id}`,{ headers:admin, data:{ isAdmin:true } })).ok()).toBe(true);
  await page.reload();
  await page.getByRole('button',{name:'Account',exact:true}).click();
  await page.getByRole('button',{name:'Super admin panel',exact:true}).click();
  await expect(page.getByText('Accounts',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Users',exact:true}).click();
  await expect(page.getByText(/^boss-\d+@example\.test$/).first()).toBeVisible();
  await expect(page.getByText(/AI requests/).first()).toBeVisible();
  await page.getByRole('button',{name:'Promo codes',exact:true}).click();
  await page.getByLabel('Code (letters and digits, e.g. RAMADAN25)',{exact:true}).fill('WELCOME30');
  await page.getByRole('button',{name:'Team',exact:true}).click();
  await page.getByLabel('Discount %',{exact:true}).fill('30');
  await page.getByRole('button',{name:'Create code',exact:true}).click();
  await expect(page.getByText('30% off Team',{exact:true})).toBeVisible();
  await page.screenshot({ path:'mobile/.expo/preview-admin.png',fullPage:true });
  await page.getByRole('button',{name:'Close',exact:true}).first().click();
  // The code on the Account screen: Team's 499 becomes 349.
  await page.getByLabel('Have a promo code?',{exact:true}).fill('welcome30');
  await page.getByRole('button',{name:'Apply code',exact:true}).click();
  await expect(page.getByText('349 EGP / month (was 499)',{exact:true})).toBeVisible();
  await expect(page.getByText(/^Promo code WELCOME30: 30% off the Team plan/)).toBeVisible();
});
test('typed quick-add text is understood like a voice note when signed in, and saved as written without an account',async({page})=>{
  test.setTimeout(120000);
  let sent='';
  await page.route('**/api/assistant/status',route=>route.fulfill({ json:{ configured:true,model:'gpt-6-luna' } }));
  await page.route('**/api/assistant/chat',route=>{ sent=route.request().postDataJSON().message; return route.fulfill({ json:{ reply:'I found 2 tasks.',actions:[
    { type:'add_task',title:'Call Ahmed',due:'2026-11-05',time:'10:00',targetId:null,priority:1 },
    { type:'add_task',title:'Send the offer',due:null,time:null,targetId:null,priority:2 }] } }); });
  // Without an account there is no assistant: quick add saves the text as one task, as before.
  await page.goto('/'); await page.getByRole('button',{name:'Continue offline',exact:true}).click();
  await page.getByRole('button',{name:'Tasks',exact:true}).click();
  await page.getByLabel('Quick add a task',{exact:true}).fill('Buy milk');
  await page.getByRole('button',{name:'Add',exact:true}).click();
  await expect(page.getByText('Buy milk',{exact:true})).toBeVisible();
  // Signed in, the same box opens the review with the assistant's split.
  await registerVoiceUser(page,'typed');
  await page.getByRole('button',{name:'Tasks',exact:true}).click();
  await page.getByLabel('Quick add a task',{exact:true}).fill('call ahmed tomorrow at 10 and send the offer');
  await page.getByRole('button',{name:'Add',exact:true}).click();
  await expect(page.getByText('Check them. Save them.',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Save all 2 tasks',exact:true})).toBeVisible();
  expect(sent).toBe('call ahmed tomorrow at 10 and send the offer');
  await page.getByRole('button',{name:'Save all 2 tasks',exact:true}).click();
  // The saved tasks are on the board (one is also in the check-in strip when its time has come).
  await expect(page.getByText('Call Ahmed',{exact:true}).last()).toBeVisible();
  await expect(page.getByText('Send the offer',{exact:true})).toBeVisible();
});
test('tasks at the same time or within an hour of another get a clash warning, in the review and in the editor',async({page})=>{
  test.setTimeout(120000);
  await page.route('**/api/assistant/status',route=>route.fulfill({ json:{ configured:true,model:'gpt-6-luna' } }));
  await page.route('**/api/assistant/chat',route=>route.fulfill({ json:{ reply:'I found 2 tasks.',actions:[
    { type:'add_task',title:'Call Ahmed',due:'2027-03-01',time:'10:00',targetId:null,priority:1 },
    { type:'add_task',title:'Meeting with Hala',due:'2027-03-01',time:'10:30',targetId:null,priority:2 }] } }));
  await registerVoiceUser(page,'clash');
  await page.getByRole('button',{name:'Tasks',exact:true}).click();
  await page.getByLabel('Quick add a task',{exact:true}).fill('call ahmed at 10 and meeting with hala at 10:30 on march 1');
  await page.getByRole('button',{name:'Add',exact:true}).click();
  await expect(page.getByText('2 of these clash with your schedule. Check the warnings below.',{exact:true})).toBeVisible();
  await expect(page.getByText('⚠️ 30 min from “Meeting with Hala” (10:30)',{exact:true})).toBeVisible();
  await expect(page.getByText('⚠️ 30 min from “Call Ahmed” (10:00)',{exact:true})).toBeVisible();
  await page.screenshot({ path:'mobile/.expo/preview-clash.png' });
  await page.getByRole('button',{name:'Save all 2 tasks',exact:true}).click();
  // The editor warns too when the chosen time is close to another task.
  await page.getByRole('button',{name:'Edit',exact:true}).filter({ hasText:'Call Ahmed' }).first().click();
  await expect(page.getByText('⚠️ 30 min from “Meeting with Hala” (10:30)',{exact:true})).toBeVisible();
});
test('a task\'s details show under its title in the list and the matrix, without opening it',async({page})=>{
  await page.goto('/'); await page.getByRole('button',{name:'Continue offline',exact:true}).click();
  await page.getByRole('button',{name:'Tasks',exact:true}).click();
  const add=async(title:string,details?:string)=>{
    await page.getByRole('button',{name:'Add task',exact:true}).click();
    await page.getByLabel('Title',{exact:true}).fill(title);
    if(details) await page.getByLabel('Details',{exact:true}).fill(details);
    await page.getByRole('button',{name:'Save task',exact:true}).click();
  };
  await add('Call the supplier','اسأله عن سعر الشحنة\nوميعاد التسليم');
  await add('Water the plants');
  const preview=page.getByLabel('Details: اسأله عن سعر الشحنة وميعاد التسليم',{exact:true}); // Line breaks become one line.
  await expect(preview).toBeVisible(); // In the matrix …
  await page.getByRole('button',{name:'List',exact:true}).click();
  await expect(preview).toBeVisible(); // … and in the list.
  await expect(page.getByLabel(/^Details: /)).toHaveCount(1); // A task without details shows none.
  // Editing the details updates the preview.
  await page.getByText('Call the supplier',{exact:true}).click();
  await page.getByLabel('Details',{exact:true}).fill('Ask for the new price');
  await page.getByRole('button',{name:'Save task',exact:true}).click();
  await expect(page.getByLabel('Details: Ask for the new price',{exact:true})).toBeVisible();
});
test('a repeating task: set it in the editor, complete it, and the next one appears; Undo takes both back',async({page})=>{
  await page.goto('/'); await page.getByRole('button',{name:'Continue offline',exact:true}).click();
  await page.getByRole('button',{name:'Tasks',exact:true}).click();
  await page.getByRole('button',{name:'Add task',exact:true}).click();
  await page.getByLabel('Title',{exact:true}).fill('Weekly report');
  await page.getByRole('button',{name:'Weekly',exact:true}).click(); // No date yet: it starts today, on today's weekday.
  await expect(page.getByText('When you complete it, the next one is added by itself.',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'+',exact:true}).click(); // Every 2 weeks.
  await expect(page.getByLabel('Repeats',{exact:true})).toHaveText(/^Every 2 weeks · /);
  await page.getByRole('button',{name:'Save task',exact:true}).click();
  await page.getByRole('button',{name:'List',exact:true}).click();
  await expect(page.getByText(/· ↻ Every 2 weeks · /)).toHaveCount(1);
  // Completing it keeps it as done and adds the one two weeks later.
  await page.getByRole('button',{name:'Complete',exact:true}).click();
  await expect(page.getByText('Weekly report',{exact:true})).toHaveCount(1);
  const saved=await page.evaluate(()=>Object.values(JSON.parse(localStorage.getItem('mypa_expo_v1')!).scopes.guest.records as Record<string,any>).filter(r=>r.title==='Weekly report'));
  expect(saved).toHaveLength(2);
  const [first,next]=[saved.find(r=>r.done),saved.find(r=>!r.done)];
  const twoWeeks=new Date(`${first.due}T12:00:00`);twoWeeks.setDate(twoWeeks.getDate()+14);
  expect(next.due).toBe(`${twoWeeks.getFullYear()}-${String(twoWeeks.getMonth()+1).padStart(2,'0')}-${String(twoWeeks.getDate()).padStart(2,'0')}`);
  expect(next.id).toBe(`${first.id}-${next.due}`);
  expect(next.repeat).toEqual(first.repeat);
  // One Undo takes back both the completion and the added task.
  await page.getByRole('button',{name:'Undo last change',exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>Object.values(JSON.parse(localStorage.getItem('mypa_expo_v1')!).scopes.guest.records as Record<string,any>).filter(r=>r.title==='Weekly report').map(r=>r.done))).toEqual([false]);
});
test('a quick command can make a repeating task',async({page})=>{
  await page.goto('/'); await page.getByRole('button',{name:'Continue offline',exact:true}).click();
  await page.getByRole('button',{name:'Library',exact:true}).click(); await page.getByRole('button',{name:'Commands',exact:true}).click();
  await page.getByLabel('Command',{exact:true}).fill('اضف اشرب مية كل يوم الساعة ٩ م');
  await page.getByRole('button',{name:'Preview',exact:true}).click();
  await expect(page.getByText(/· ↻ Daily$/)).toBeVisible();
  await page.getByRole('button',{name:'Apply command',exact:true}).click();
  const task=await page.evaluate(()=>Object.values(JSON.parse(localStorage.getItem('mypa_expo_v1')!).scopes.guest.records as Record<string,any>).find(r=>r.title==='اشرب مية'));
  expect(task.repeat).toEqual({ kind:'daily' }); expect(task.time).toBe('21:00');
});
test('the Today screen shows the morning briefing for your day',async({page})=>{
  const today=new Date(),key=(d:Date)=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  const past=new Date(today);past.setDate(past.getDate()-3);
  // Three tasks today (one at 10:00, one marked urgent), and one overdue.
  await page.addInitScript(([day,overdue])=>{ if(sessionStorage.getItem('seeded')) return; sessionStorage.setItem('seeded','1');
    const task=(id:string,f:object)=>({id,kind:'task',title:id,q:2,done:false,items:[],...f});
    localStorage.setItem('mypa_expo_v1',JSON.stringify({scopes:{guest:{records:{a:task('Call Ahmed',{id:'a',due:day,time:'10:00'}),b:task('Send the offer',{id:'b',due:day,q:1}),c:task('Read report',{id:'c',due:day}),d:task('Pay the bill',{id:'d',due:overdue})},baseline:{},conflicts:[]}},language:'en',focusEnd:null}));
  },[key(today),key(past)]);
  await page.goto('/'); await page.getByRole('button',{name:'Continue offline',exact:true}).click();
  const card=page.getByLabel('Your day',{exact:true});
  await expect(card).toContainText('📋 3 tasks today');
  await expect(card).toContainText('⏰ First at 10:00: “Call Ahmed”');
  await expect(card).toContainText('⭐ Most important: “Send the offer”');
  await expect(card).toContainText('⚠️ 1 overdue from before');
  await page.getByRole('button',{name:'Plan my day with the assistant',exact:true}).click();
  await expect(page.getByLabel('Message your assistant',{exact:true})).toBeVisible(); // Opens the assistant.
});
test('the morning briefing can be turned off or moved, and the setting follows the account',async({page})=>{
  await registerVoiceUser(page,'briefing');
  await page.getByRole('button',{name:'08:00',exact:true}).click(); // Default: on, at 08:00.
  await page.getByRole('button',{name:'07:00',exact:true}).click();
  await page.getByRole('button',{name:'Turn off morning briefing',exact:true}).click();
  await expect(page.getByRole('button',{name:'Turn on morning briefing',exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'07:00',exact:true})).toBeVisible(); // The weekly review still uses the time.
  await page.getByRole('button',{name:'Turn off weekly review',exact:true}).click();
  await expect(page.getByRole('button',{name:'07:00',exact:true})).toHaveCount(0); // Times are hidden while both are off.
  await page.getByRole('button',{name:'Turn on weekly review',exact:true}).click();
  // Saved with the account on the server …
  await expect.poll(async()=>(await (await page.request.get('/api/preferences',{ headers:{ 'X-MyPA-Client':'web-cookie' } })).json()).briefing).toEqual({ on:false,time:'07:00',review:true });
  // … and kept after a reload.
  await page.reload(); await page.getByRole('button',{name:'Account',exact:true}).click();
  await page.getByRole('button',{name:'Turn on morning briefing',exact:true}).click();
  await expect(page.getByRole('button',{name:'07:00',exact:true})).toBeVisible();
});
test('push notifications can be turned on and off for this browser, and signing out turns them off',async({page})=>{
  // A browser push subscription (a headless browser cannot reach a real push service). Its keys have the real sizes.
  await page.addInitScript(()=>{
    const b64=(n:number)=>btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(n)))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
    let sub:any=null;const w=window as any;w.__registered=0;
    const manager={ getSubscription:async()=>sub, subscribe:async(o:any)=>{ const p256dh=b64(65),auth=b64(16);sub={ endpoint:'https://fcm.googleapis.com/fcm/send/'+b64(20),options:o,toJSON(){return{endpoint:this.endpoint,keys:{p256dh,auth}};},unsubscribe:async()=>{sub=null;return true;} };return sub; } };
    const registration={ pushManager:manager };
    Object.defineProperty(navigator,'serviceWorker',{ value:{ register:async()=>{ w.__registered++;return registration; },getRegistration:async()=>w.__registered?registration:undefined,ready:Promise.resolve(registration) } });
    w.PushManager=function(){};
    w.Notification=Object.assign(function(){},{ permission:'default',requestPermission:async()=>'granted' });
  });
  await page.route('**/api/push/key',route=>route.fulfill({ json:{ key:'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8' } }));
  await registerVoiceUser(page,'push');
  const devices=async()=>(await (await page.request.post('/api/push/test',{ headers:{ 'X-MyPA-Client':'web-cookie' } })).json());
  await expect(page.getByText(/^Get told right away/)).toBeVisible();
  await page.getByRole('button',{name:'Turn on push notifications',exact:true}).click();
  await expect(page.getByText('Push notifications are on for this device.',{exact:true})).toBeVisible();
  expect(await page.evaluate(()=>(window as any).__registered)).toBeGreaterThan(0); // The service worker is registered.
  // The server now knows this browser (the test push to it fails here: there is no real push service in tests).
  expect(await devices()).toEqual({ sent:0,failed:1 });
  await page.getByRole('button',{name:'Turn off push notifications',exact:true}).click();
  await expect(page.getByRole('button',{name:'Turn on push notifications',exact:true})).toBeVisible();
  expect(await devices()).toEqual({ sent:0,failed:0 }); // Forgotten by the server too.
  // On again, then sign out: the device is unsubscribed first.
  await page.getByRole('button',{name:'Turn on push notifications',exact:true}).click();
  await expect(page.getByText('Push notifications are on for this device.',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Sign out',exact:true}).click();
  await expect(page.getByText('Welcome back',{exact:true})).toBeVisible();
  expect(await page.evaluate(async()=>!!(await (await navigator.serviceWorker.getRegistration('/'))?.pushManager.getSubscription()))).toBe(false);
});
// The newest email the test API "sent" to this address (written to test-results/outbox.jsonl), and its link.
async function emailTo(address:string, subject:RegExp) {
  const { readFile } = await import('node:fs/promises');
  let found:{ subject:string; text:string }|undefined;
  await expect.poll(async () => { const lines = (await readFile('test-results/outbox.jsonl','utf8').catch(() => '')).split('\n').filter(Boolean).map(l => JSON.parse(l));
    found = lines.reverse().find(m => m.to === address && subject.test(m.subject)); return !!found; }).toBe(true);
  return /http:\/\/127\.0\.0\.1:5188\/\S+/.exec(found!.text)![0];
}
test('a new account confirms its email from the emailed link',async({page})=>{
  const email=`verify-${Date.now()}@example.test`;
  await page.goto('/'); await page.getByRole('button',{name:'Register instead',exact:true}).click();
  await page.getByLabel('Name',{exact:true}).fill('Vera'); await page.getByLabel('Email',{exact:true}).fill(email);
  await page.getByLabel('Password (10+ characters)',{exact:true}).fill('long-password-123');
  await page.getByRole('button',{name:'Create account',exact:true}).click(); await savedRecoveryCode(page);
  await expect(page.getByText(`Please confirm your email: we sent a link to ${email}.`,{exact:true})).toBeVisible();
  const link=await emailTo(email,/^Confirm your email/);
  expect(link).toMatch(/\/api\/auth\/verify\?token=/);
  await page.goto(link); // The API confirms it and sends the browser back to the app.
  await expect(page.getByText('Your email is confirmed ✓',{exact:true})).toBeVisible();
  expect(new URL(page.url()).search).toBe(''); // The result leaves the address bar.
  await page.getByRole('button',{name:'OK',exact:true}).click();
  await expect(page.getByText(/^Please confirm your email/)).toHaveCount(0);
});
test('forgot password: the emailed link lets you choose a new password and signs you in',async({page})=>{
  const email=`forgot-${Date.now()}@example.test`;
  await page.request.post('/api/auth/register',{ data:{ email,name:'Fadi',password:'old-password-1234',language:'en' } });
  await page.goto('/'); await page.getByRole('button',{name:'Forgot password?',exact:true}).click();
  await page.getByRole('button',{name:'Email me a link instead',exact:true}).click(); // Shown because this server can send email.
  await page.getByLabel('Email',{exact:true}).fill(email);
  await page.getByRole('button',{name:'Send reset link',exact:true}).click();
  await expect(page.getByText(/^If an account uses this email/)).toBeVisible();
  const link=await emailTo(email,/^Reset your My PA password/);
  expect(link).toMatch(/\/#reset=[\w-]{43}$/);
  await page.goto(link);
  await expect(page.getByText('Choose a new password',{exact:true})).toBeVisible();
  expect(new URL(page.url()).hash).toBe(''); // The link leaves the address bar at once.
  await page.getByLabel('New password (10+ characters)',{exact:true}).fill('new-password-5678');
  await page.getByLabel('New password again',{exact:true}).fill('new-password-567');
  await expect(page.getByText('The two passwords are not the same.',{exact:true})).toBeVisible();
  await page.getByLabel('New password again',{exact:true}).fill('new-password-5678');
  await page.getByRole('button',{name:'Save new password',exact:true}).click();
  await page.getByRole('button',{name:'Account',exact:true}).click();
  await expect(page.getByRole('button',{name:'Sign out',exact:true})).toBeVisible(); // Signed in.
  const login=(password:string)=>page.request.post('/api/auth/login',{ data:{ email,password } }).then(r=>r.status());
  expect(await login('old-password-1234')).toBe(401);
  expect(await login('new-password-5678')).toBe(200);
});
test('forgot password with the recovery code shown at registration, without any email',async({page})=>{
  const email=`code-${Date.now()}@example.test`;
  await page.goto('/'); await page.getByRole('button',{name:'Register instead',exact:true}).click();
  await page.getByLabel('Name',{exact:true}).fill('Rami'); await page.getByLabel('Email',{exact:true}).fill(email);
  await page.getByLabel('Password (10+ characters)',{exact:true}).fill('old-password-1234');
  await page.getByRole('button',{name:'Create account',exact:true}).click();
  // The code is shown once, to save.
  const shown=page.getByLabel('Your recovery code',{exact:true});
  await expect(shown).toHaveText(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  const code=(await shown.textContent())!;
  await page.getByRole('button',{name:'I saved it',exact:true}).click();
  await expect(shown).toHaveCount(0);
  await page.getByRole('button',{name:'Account',exact:true}).click();
  await expect(page.getByText(/^You have a recovery code\./)).toBeVisible();
  await page.getByRole('button',{name:'Sign out',exact:true}).click();
  // Forgot password: email, the code typed carelessly (lower case, spaces), and a new password.
  await page.getByRole('button',{name:'Forgot password?',exact:true}).click();
  await page.getByLabel('Email',{exact:true}).fill(email);
  await page.getByLabel('Recovery code',{exact:true}).fill(code.toLowerCase().replace(/-/g,' '));
  await page.getByLabel('New password (10+ characters)',{exact:true}).fill('new-password-5678');
  await page.getByLabel('New password again',{exact:true}).fill('new-password-5678');
  await page.getByRole('button',{name:'Set new password',exact:true}).click();
  // Signed in, with a new code to save (the used one stops working).
  await expect(shown).toHaveText(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  expect(await shown.textContent()).not.toBe(code);
  await page.getByRole('button',{name:'I saved it',exact:true}).click();
  await page.getByRole('button',{name:'Account',exact:true}).click();
  await expect(page.getByRole('button',{name:'Sign out',exact:true})).toBeVisible();
  const login=(password:string)=>page.request.post('/api/auth/login',{ data:{ email,password } }).then(r=>r.status());
  expect(await login('old-password-1234')).toBe(401);
  expect(await login('new-password-5678')).toBe(200);
  const reuse=await page.request.post('/api/auth/recover',{ data:{ email,code,password:'third-password-9999' } });
  expect(reuse.status()).toBe(401);
});
test('on the board, today\'s tasks are in Do now and later days\' tasks in Schedule',async({page})=>{
  test.setTimeout(120000);
  const day=(offset:number)=>{const d=new Date();d.setDate(d.getDate()+offset);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;};
  await page.route('**/api/assistant/status',route=>route.fulfill({ json:{ configured:true,model:'gpt-6-luna' } }));
  // Both proposed as urgent: the board still puts tomorrow's in Schedule until its day.
  await page.route('**/api/assistant/chat',route=>route.fulfill({ json:{ reply:'I found 2 tasks.',actions:[
    { type:'add_task',title:'Pay the electricity bill',due:day(0),time:null,targetId:null,priority:1 },
    { type:'add_task',title:'Visit the bank',due:day(1),time:null,targetId:null,priority:1 }] } }));
  await registerVoiceUser(page,'board');
  await page.getByRole('button',{name:'Tasks',exact:true}).click();
  await page.getByLabel('Quick add a task',{exact:true}).fill('pay the electricity bill today and visit the bank tomorrow');
  await page.getByRole('button',{name:'Add',exact:true}).click();
  await page.getByRole('button',{name:'Save all 2 tasks',exact:true}).click();
  const box=(name:string,hint:string)=>page.locator('div').filter({ has:page.getByText(name,{exact:true}) }).filter({ has:page.getByText(hint,{exact:true}) }).last();
  await expect(box('Do now','Urgent + important').getByText('Pay the electricity bill',{exact:true})).toBeVisible();
  await expect(box('Schedule','Important, not urgent').getByText('Visit the bank',{exact:true})).toBeVisible();
  await expect(box('Do now','Urgent + important').getByText('Visit the bank',{exact:true})).toHaveCount(0);
  await page.screenshot({ path:'mobile/.expo/preview-board-dates.png' });
});

test('the board moves tasks between To do, Doing and Done, and comments show on the card',async({page})=>{
  await page.goto('/'); await page.getByRole('button',{name:'Continue offline',exact:true}).click();
  await page.getByRole('button',{name:'Tasks',exact:true}).click();
  for (const title of ['Draft the plan','Book the hall']) { await page.getByLabel('Quick add a task',{exact:true}).fill(title); await page.getByLabel('Quick add a task',{exact:true}).press('Enter'); }
  await page.getByRole('button',{name:'Board',exact:true}).click();
  const column=(name:string)=>page.getByLabel(`${name} column`,{exact:true});
  await expect(column('To do').getByText('Draft the plan',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Start: Draft the plan',exact:true}).click();
  await expect(column('Doing').getByText('Draft the plan',{exact:true})).toBeVisible();
  await expect(column('To do').getByText('Draft the plan',{exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'Done: Book the hall',exact:true}).click();
  await expect(column('Done').getByText('Book the hall',{exact:true})).toBeVisible();
  // A comment, from the task's editor; the card then shows its count.
  await page.getByRole('button',{name:'Edit: Draft the plan',exact:true}).click();
  await page.getByLabel('Write a comment',{exact:true}).fill('Waiting for the numbers from Ahmed');
  await page.getByRole('button',{name:'Post comment',exact:true}).click();
  await expect(page.getByLabel('You: Waiting for the numbers from Ahmed',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Cancel',exact:true}).click();
  await expect(column('Doing').getByText(/💬 1/)).toBeVisible();
  // Deleting the task takes its comment with it.
  await page.getByRole('button',{name:'Edit: Draft the plan',exact:true}).click();
  await page.getByRole('button',{name:'Delete task',exact:true}).click(); await page.getByRole('button',{name:'Confirm delete',exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>Object.values(JSON.parse(localStorage.getItem('mypa_expo_v1')!).scopes.guest.records as Record<string,any>).filter(r=>r.kind==='comment').length)).toBe(0);
});
test('the calendar shows tasks on their days, repeating ones on coming dates, and adds a task to a chosen day',async({page})=>{
  await page.goto('/'); await page.getByRole('button',{name:'Continue offline',exact:true}).click();
  await page.getByRole('button',{name:'Tasks',exact:true}).click();
  await page.getByRole('button',{name:'Calendar',exact:true}).click();
  await page.getByRole('button',{name:'+ Add task',exact:true}).click(); // Today is chosen at first.
  await page.getByLabel('Title',{exact:true}).fill('Gym');
  await page.getByRole('button',{name:'Daily',exact:true}).click();
  await page.getByRole('button',{name:'Save task',exact:true}).click();
  await expect(page.getByRole('button',{name:'Edit: Gym',exact:true})).toHaveCount(1);
  // Tomorrow shows it as a coming repeat.
  const tomorrow=await page.evaluate(()=>{ const d=new Date(); d.setDate(d.getDate()+1); return d.toLocaleDateString('en-GB',{weekday:'long',day:'numeric',month:'long'}); });
  await page.getByRole('button',{name:'Week',exact:true}).click();
  await expect(page.getByText('↻ repeats').first()).toBeVisible();
  await page.getByRole('button',{name:'Month',exact:true}).click();
  await page.getByRole('button',{name:new RegExp(`^${tomorrow}: `)}).first().click();
  await expect(page.getByText('↻ repeats',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Next month',exact:true}).click();
  await expect(page.getByText(await page.evaluate(()=>{ const d=new Date(); return new Date(d.getFullYear(),d.getMonth()+1,1).toLocaleDateString('en-GB',{month:'long',year:'numeric'}); }),{exact:true})).toBeVisible();
});
test('a backup downloads as a file and restores what was deleted, adding nothing twice',async({page})=>{
  await page.goto('/'); await page.getByRole('button',{name:'Continue offline',exact:true}).click();
  await page.getByRole('button',{name:'Tasks',exact:true}).click();
  await page.getByLabel('Quick add a task',{exact:true}).fill('Renew the passport'); await page.getByLabel('Quick add a task',{exact:true}).press('Enter');
  await page.getByRole('button',{name:'Account',exact:true}).click();
  const [download]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Download backup',exact:true}).click()]);
  expect(download.suggestedFilename()).toMatch(/^my-pa-backup-\d{4}-\d{2}-\d{2}\.json$/);
  const file=await download.path();
  // Delete the task, then restore it from the file.
  await page.getByRole('button',{name:'Tasks',exact:true}).click();
  await page.getByRole('button',{name:'List',exact:true}).click();
  await page.getByText('Renew the passport',{exact:true}).click();
  await page.getByRole('button',{name:'Delete task',exact:true}).click(); await page.getByRole('button',{name:'Confirm delete',exact:true}).click();
  await expect(page.getByText('Renew the passport',{exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'Account',exact:true}).click();
  const restore=async()=>{ const [chooser]=await Promise.all([page.waitForEvent('filechooser'),page.getByRole('button',{name:'Restore from backup',exact:true}).click()]); await chooser.setFiles(file); };
  await restore();
  await expect(page.getByText('Restored: 1 added, 0 updated to the newer copy.',{exact:true})).toBeVisible();
  await restore();
  await expect(page.getByText('Everything in this backup is already here.',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Tasks',exact:true}).click();
  await expect(page.getByText('Renew the passport',{exact:true})).toBeVisible();
});
test('photos and files attach to a task, upload to the account, and open again',async({page})=>{
  await registerVoiceUser(page,'attach');
  await page.getByRole('button',{name:'Tasks',exact:true}).click();
  await page.getByRole('button',{name:'Add task',exact:true}).click();
  await page.getByLabel('Title',{exact:true}).fill('Fix the sink');
  // A tiny PNG (a 1×1 pixel) and a text file.
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==','base64');
  const [chooser]=await Promise.all([page.waitForEvent('filechooser'),page.getByRole('button',{name:'Attach file or photo',exact:true}).click()]);
  await chooser.setFiles([{ name:'sink.png',mimeType:'image/png',buffer:png },{ name:'quote.txt',mimeType:'text/plain',buffer:Buffer.from('Plumber: 450 EGP') }]);
  await expect(page.getByRole('button',{name:'Open sink.png',exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Open quote.txt',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Save task',exact:true}).click();
  await page.getByRole('button',{name:'List',exact:true}).click();
  await expect(page.getByText(/📎 2/)).toBeVisible();
  // Reopen: the photo shows from the server, and the text file downloads with its contents.
  await page.getByText('Fix the sink',{exact:true}).click();
  await expect(page.locator('img[src^="data:image/png;base64,"]')).toHaveCount(1);
  const [download]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Open quote.txt',exact:true}).click()]);
  expect(await download.createReadStream().then(async s=>{ let t=''; for await (const c of s) t+=c; return t; })).toBe('Plumber: 450 EGP');
  // Removing one asks first; saving then deletes it from the server.
  await page.getByRole('button',{name:'Remove quote.txt',exact:true}).click();
  await page.getByRole('button',{name:'Confirm removing quote.txt',exact:true}).click();
  await page.getByRole('button',{name:'Save task',exact:true}).click();
  await expect(page.getByText(/📎 1/)).toBeVisible();
});