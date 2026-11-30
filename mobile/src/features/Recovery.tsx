import { useState } from 'react';
import { Modal, ScrollView, Text, View } from 'react-native';
import { createRecoveryCode, dismissRecoveryCode, forgotPassword, recoverWithCode, refreshMe, resendVerification, resetPassword, useStore } from '../data/store';
import { Button, Card, Field, Label, Notice, styles, useText, useTheme } from '../app/ui';

// Email verification and "forgot password" screens (server/recovery.ts).

const message = (e:unknown) => e instanceof Error ? e.message : String(e);

/** "Forgot password?": with the recovery code (always), or by an emailed link when the server can send email. */
export function ForgotPassword({ initialEmail, back }:{ initialEmail:string; back:()=>void }) {
  const s = useStore(), [byEmail,setByEmail] = useState(false);
  return byEmail ? <EmailReset initialEmail={initialEmail} back={() => setByEmail(false)}/> : <CodeReset initialEmail={initialEmail} back={back} emailInstead={s.recovery ? () => setByEmail(true) : undefined}/>;
}
/** Email, recovery code and a new password: signs in and shows the code that replaces the used one. */
function CodeReset({ initialEmail, back, emailInstead }:{ initialEmail:string; back:()=>void; emailInstead?:()=>void }) {
  const t = useText(), [email,setEmail] = useState(initialEmail), [code,setCode] = useState(''), [password,setPassword] = useState(''), [again,setAgain] = useState(''), [error,setError] = useState(''), [working,setWorking] = useState(false);
  const ready = /^\S+@\S+\.\S+$/.test(email.trim()) && code.replace(/[^A-Za-z0-9]/g, '').length >= 12 && password.length >= 10 && password === again;
  const save = async () => { setWorking(true); setError(''); try { await recoverWithCode(email, code, password); } catch (e) { setError(message(e)); } finally { setWorking(false); } };
  return <Card><Label big>{t('Forgot your password?','نسيت كلمة السر؟')}</Label>
    <Label>{t('Use the recovery code you saved when you made your account (it looks like K7QM-2XRP-9TDA), and choose a new password.','استخدم كود الاسترجاع اللي حفظته لما عملت حسابك (شكله زي K7QM-2XRP-9TDA)، واختار كلمة سر جديدة.')}</Label>
    <Field label={t('Email','البريد الإلكتروني')} value={email} onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address"/>
    <Field label={t('Recovery code','كود الاسترجاع')} value={code} onChangeText={setCode} autoCapitalize="characters" autoCorrect={false}/>
    <Field label={t('New password (10+ characters)','كلمة السر الجديدة (١٠ أحرف على الأقل)')} value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none"/>
    <Field label={t('New password again','كلمة السر الجديدة مرة تانية')} value={again} onChangeText={setAgain} secureTextEntry autoCapitalize="none"/>
    {!!again && again !== password && <Notice tone="error">{t('The two passwords are not the same.','كلمتين السر مش زي بعض.')}</Notice>}
    {!!error && <Notice tone="error">{error}</Notice>}
    <Button title={working ? t('Saving…','جارٍ الحفظ…') : t('Set new password','غيّر كلمة السر')} disabled={working || !ready} onPress={() => void save()}/>
    <Label small>{t('No code? Sign in with Google or Apple if you used it, or ask the app owner to set a new password for you.','ماعندكش كود؟ ادخل بـ Google أو Apple لو كنت بتستخدمهم، أو اطلب من صاحب التطبيق يحط لك كلمة سر جديدة.')}</Label>
    {emailInstead && <Button title={t('Email me a link instead','ابعتلي رابط على البريد بدل كده')} secondary onPress={emailInstead}/>}
    <Button title={t('Back to sign in','رجوع لتسجيل الدخول')} secondary onPress={back}/></Card>;
}
/** Asks for the email and sends a reset link. The answer is the same whether or not it has an account. */
function EmailReset({ initialEmail, back }:{ initialEmail:string; back:()=>void }) {
  const t = useText(), [email,setEmail] = useState(initialEmail), [sent,setSent] = useState(false), [error,setError] = useState(''), [working,setWorking] = useState(false);
  const send = async () => { setWorking(true); setError(''); try { await forgotPassword(email); setSent(true); } catch (e) { setError(message(e)); } finally { setWorking(false); } };
  return <Card><Label big>{t('Reset your password','تغيير كلمة السر')}</Label>
    {sent ? <Notice>{t('If an account uses this email, a link to choose a new password is on its way. It works once, for one hour. Check your spam folder too.','لو فيه حساب بالبريد ده، هيوصله رابط لاختيار كلمة سر جديدة. الرابط شغال مرة واحدة ولمدة ساعة. بص في الـ Spam كمان.')}</Notice>
      : <><Label>{t('Enter your account\'s email and we\'ll send you a link to choose a new password.','اكتب بريد حسابك وهنبعتلك رابط تختار بيه كلمة سر جديدة.')}</Label>
        <Field label={t('Email','البريد الإلكتروني')} value={email} onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address"/>
        {!!error && <Notice tone="error">{error}</Notice>}
        <Button title={working ? t('Sending…','جارٍ الإرسال…') : t('Send reset link','ابعت رابط التغيير')} disabled={working || !/^\S+@\S+\.\S+$/.test(email.trim())} onPress={() => void send()}/></>}
    <Button title={t('Back to sign in','رجوع لتسجيل الدخول')} secondary onPress={back}/></Card>;
}

/** Opened from the emailed link: choose a new password, then you are signed in. */
export function ResetPassword({ token, done }:{ token:string; done:()=>void }) {
  const t = useText(), [password,setPassword] = useState(''), [again,setAgain] = useState(''), [error,setError] = useState(''), [working,setWorking] = useState(false);
  const mismatch = !!again && again !== password;
  const save = async () => { setWorking(true); setError(''); try { await resetPassword(token, password); done(); } catch (e) { setError(message(e)); } finally { setWorking(false); } };
  return <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.content,{ flexGrow:1,justifyContent:'center' }]}><Card>
    <Label big>{t('Choose a new password','اختار كلمة سر جديدة')}</Label>
    <Label>{t('After this, you\'re signed in here and signed out everywhere else.','بعدها هتكون داخل هنا، وخارج من أي جهاز تاني.')}</Label>
    <Field label={t('New password (10+ characters)','كلمة السر الجديدة (١٠ أحرف على الأقل)')} value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none"/>
    <Field label={t('New password again','كلمة السر الجديدة مرة تانية')} value={again} onChangeText={setAgain} secureTextEntry autoCapitalize="none"/>
    {mismatch && <Notice tone="error">{t('The two passwords are not the same.','كلمتين السر مش زي بعض.')}</Notice>}
    {!!error && <Notice tone="error">{error}</Notice>}
    <Button title={working ? t('Saving…','جارٍ الحفظ…') : t('Save new password','احفظ كلمة السر')} disabled={working || password.length < 10 || password !== again} onPress={() => void save()}/>
    <Button title={t('Cancel','إلغاء')} secondary onPress={done}/></Card></ScrollView>;
}

/** The recovery code, shown once to save: after registering, after making a new one, and after using one. */
export function RecoveryCodeModal() {
  const t = useText(), s = useStore(), c = useTheme();
  if (!s.recoveryCode) return null;
  return <Modal visible transparent animationType="fade" onRequestClose={() => {}}>
    <View style={{ flex:1,backgroundColor:'rgba(0,0,0,0.45)',justifyContent:'center',padding:20 }}><Card>
      <Label big>{t('Save your recovery code','احفظ كود الاسترجاع')}</Label>
      <Label>{t('If you ever forget your password, this code lets you choose a new one. Write it down or keep it in your notes or password manager. It is shown only now, and works once (you then get a new one).','لو نسيت كلمة السر في يوم، الكود ده هيخليك تختار واحدة جديدة. اكتبه أو احفظه في ملاحظاتك أو مدير كلمات السر. مش هيظهر تاني، وبيشتغل مرة واحدة (وبعدها بتاخد كود جديد).')}</Label>
      <Text accessibilityLabel={t('Your recovery code','كود الاسترجاع بتاعك')} selectable style={{ fontSize:26,fontWeight:'800',letterSpacing:2,textAlign:'center',color:c.ink,paddingVertical:14,borderRadius:14,backgroundColor:c.sunk,fontVariant:['tabular-nums'],writingDirection:'ltr' }}>{s.recoveryCode}</Text>
      <Button title={t('I saved it','حفظته')} onPress={dismissRecoveryCode}/>
    </Card></View></Modal>;
}
/** Account: whether there is a recovery code, and making a new one (the old one stops working). */
export function RecoveryCard() {
  const t = useText(), s = useStore(), [confirm,setConfirm] = useState(false), [error,setError] = useState(''), has = !!s.session?.user.hasRecovery;
  const make = async () => { setError(''); try { await createRecoveryCode(); setConfirm(false); } catch (e) { setError(message(e)); } };
  return <Card><Label big>{t('Recovery code','كود الاسترجاع')}</Label>
    <Label>{has ? t('You have a recovery code. If you forget your password, use it from "Forgot password?" on the sign-in screen.','عندك كود استرجاع. لو نسيت كلمة السر، استخدمه من «نسيت كلمة السر؟» في شاشة الدخول.') : t('You have no recovery code yet. Make one so you can always get back in if you forget your password.','لسه ماعندكش كود استرجاع. اعمل واحد علشان تقدر ترجع لحسابك لو نسيت كلمة السر.')}</Label>
    {has && confirm ? <><Notice>{t('A new code replaces the old one, which stops working.','الكود الجديد بيلغي القديم.')}</Notice><Button title={t('Make a new code','اعمل كود جديد')} onPress={() => void make()}/><Button title={t('Cancel','إلغاء')} secondary onPress={() => setConfirm(false)}/></>
      : <Button title={has ? t('Make a new recovery code','اعمل كود استرجاع جديد') : t('Make my recovery code','اعمل كود الاسترجاع')} secondary={has} onPress={() => has ? setConfirm(true) : void make()}/>}
    {!!error && <Notice tone="error">{error}</Notice>}</Card>;
}
/** For accounts made before recovery codes: a reminder to make one. */
export function RecoveryReminder({ dismiss }:{ dismiss:()=>void }) {
  const t = useText(), s = useStore(), [error,setError] = useState('');
  if (!s.session || s.session.user.hasRecovery !== false) return null;
  return <View style={{ gap:8 }}><Notice>{t('Make a recovery code so you can get back into your account if you ever forget your password.','اعمل كود استرجاع علشان تقدر ترجع لحسابك لو نسيت كلمة السر في يوم.')}</Notice>
    {!!error && <Notice tone="error">{error}</Notice>}
    <View style={styles.row}><Button title={t('Make my recovery code','اعمل كود الاسترجاع')} onPress={() => void createRecoveryCode().catch(e => setError(message(e)))}/><Button title={t('Later','بعدين')} secondary onPress={dismiss}/></View></View>;
}
/** A reminder to confirm the email, with "send again"; and the result after the emailed link was opened. */
export function VerifyNotice({ result, dismiss }:{ result:'ok'|'failed'|null; dismiss:()=>void }) {
  const t = useText(), s = useStore(), [note,setNote] = useState(''), [working,setWorking] = useState(false);
  const unverified = !!s.session && s.session.user.verified === false && s.recovery;
  if (result === 'ok') return <View style={{ gap:8 }}><Notice>{t('Your email is confirmed ✓','تم تأكيد بريدك ✓')}</Notice><Button title={t('OK','حسناً')} secondary onPress={dismiss}/></View>;
  if (!unverified && !result) return null;
  const send = async () => { setWorking(true); try { const r = await resendVerification(); if (r.verified) { await refreshMe(); dismiss(); return; } setNote(r.sent ? t('Sent. Check your inbox (and spam).','اتبعت. بص في البريد (والـ Spam).') : t('Several were sent in the last hour; try again later.','اتبعت كذا رسالة في الساعة اللي فاتت؛ جرّب بعدين.')); } catch (e) { setNote(message(e)); } finally { setWorking(false); } };
  return <View style={{ gap:8 }}>
    <Notice tone={result === 'failed' ? 'error' : undefined}>{result === 'failed' ? t('That confirmation link has expired or was already used.','رابط التأكيد ده انتهى أو اتستخدم قبل كده.') : t(`Please confirm your email: we sent a link to ${s.session!.user.email}.`,`من فضلك أكّد بريدك: بعتنا رابط على ${s.session!.user.email}.`)}</Notice>
    {!!note && <Label small>{note}</Label>}
    <View style={styles.row}>{unverified && <Button title={t('Send again','ابعت تاني')} secondary disabled={working} onPress={() => void send()}/>}<Button title={t('Later','بعدين')} secondary onPress={dismiss}/></View>
  </View>;
}
