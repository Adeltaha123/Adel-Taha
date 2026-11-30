import { useState } from 'react';
import { deleteAccount, deletionCheck, useStore } from '../data/store';
import { disablePush } from '../services/push';
import { Button, Card, Field, Label, Notice, useText } from '../app/ui';

const message = (e:unknown) => e instanceof Error ? e.message : String(e);

/** Account → Delete account: explains what goes, then asks for the password (or the email, for accounts made with
 * Google/Apple/Meta, which have none) before deleting. */
export function DeleteAccount() {
  const t = useText(), s = useStore(), [open,setOpen] = useState(false), [needsPassword,setNeedsPassword] = useState<boolean|null>(null);
  const [value,setValue] = useState(''), [error,setError] = useState(''), [working,setWorking] = useState(false);
  const start = async () => {
    setOpen(true); setError(''); setValue(''); setNeedsPassword(null);
    try { setNeedsPassword((await deletionCheck()).needsPassword); } catch (e) { setError(message(e)); }
  };
  const remove = async () => {
    setWorking(true); setError('');
    try {
      await deleteAccount(needsPassword ? { password:value } : { email:value });
      await disablePush().catch(() => {}); // The server has already forgotten this device; this stops the browser's own subscription.
    } catch (e) { setError(message(e)); } finally { setWorking(false); }
  };
  if (!s.session) return null;
  if (!open) return <Button title={t('Delete account','حذف الحساب')} danger onPress={() => void start()}/>;
  const ready = needsPassword ? value.length > 0 : value.trim().toLowerCase() === s.session.user.email.toLowerCase();
  return <Card><Label big>{t('Delete your account?','تحذف حسابك؟')}</Label>
    <Label>{t('This deletes your account, your personal tasks, notes and habits, and their copies on this device. It cannot be undone.','ده هيحذف حسابك ومهامك وملاحظاتك وعاداتك الشخصية ونسختها على الجهاز ده. مفيش رجوع فيه.')}</Label>
    <Label>{t('Teams you own pass to the next admin or member, with their tasks. Teams with nobody else are deleted. Anything you saved on this device without an account stays here.','الفرق اللي انت صاحبها بتروح لأول مشرف أو عضو فيها ومعاها مهامها، والفرق اللي مفيهاش حد غيرك بتتحذف. اللي حفظته على الجهاز ده من غير حساب بيفضل زي ما هو.')}</Label>
    {s.plan?.active && s.plan.plan !== 'free' && <Notice>{t('Your paid plan ends with the account and is not refunded automatically. Contact the app owner about any refund.','باقتك المدفوعة بتنتهي مع الحساب ومفيش استرداد تلقائي. كلّم صاحب التطبيق لو عايز تسترد حاجة.')}</Notice>}
    {needsPassword === true && <Field label={t('Your password','كلمة السر بتاعتك')} value={value} onChangeText={setValue} secureTextEntry autoCapitalize="none"/>}
    {needsPassword === false && <Field label={t(`Type your email to confirm: ${s.session.user.email}`,`اكتب بريدك للتأكيد: ${s.session.user.email}`)} value={value} onChangeText={setValue} autoCapitalize="none" keyboardType="email-address"/>}
    {!!error && <Notice tone="error">{error}</Notice>}
    <Button title={working ? t('Deleting…','جارٍ الحذف…') : t('Delete my account forever','احذف حسابي نهائيًا')} danger disabled={working || needsPassword === null || !ready} onPress={() => void remove()}/>
    <Button title={t('Cancel','إلغاء')} secondary disabled={working} onPress={() => setOpen(false)}/></Card>;
}
