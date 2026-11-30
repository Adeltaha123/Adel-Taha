import { useState } from 'react';
import { backupFile, restoreFromBackup, useStore } from '../data/store';
import { pickTextFile, saveTextFile } from '../platform/files';
import { Button, Card, Label, Notice, useText } from '../app/ui';

const message = (e:unknown) => e instanceof Error ? e.message : String(e);

/** Account → Backup: download everything in the workspace on screen as a file, or restore from one (shared/backup.ts). */
export function BackupCard() {
  const s = useStore(), t = useText(), [note,setNote] = useState(''), [error,setError] = useState(''), [busy,setBusy] = useState(false);
  const where = s.scope === 'guest' ? t('on this device','على الجهاز ده') : s.workspaces.find(w => s.scope.endsWith(`:${w.id}`))?.personal !== false ? t('in your personal space','في مساحتك الشخصية') : t('in this team','في الفريق ده');
  const run = async (fn:() => Promise<void>) => { setBusy(true); setNote(''); setError(''); try { await fn(); } catch (e) { setError(message(e)); } finally { setBusy(false); } };
  const download = () => run(async () => { const file = backupFile(); await saveTextFile(file.name, file.text); setNote(t(`Saved ${file.name}. Keep it somewhere safe, like your email or cloud drive.`,`اتحفظ ${file.name}. خليه في مكان أمان زي إيميلك أو الدرايف.`)); });
  const restore = () => run(async () => {
    const text = await pickTextFile(); if (text === null) return;
    const { added, updated } = restoreFromBackup(text);
    setNote(added || updated ? t(`Restored: ${added} added, ${updated} updated to the newer copy.`,`اترجعت: ${added} اتضافوا و${updated} اتحدثوا للنسخة الأحدث.`) : t('Everything in this backup is already here.','كل اللي في النسخة دي موجود هنا بالفعل.'));
  });
  return <Card><Label big>{t('Backup','نسخة احتياطية')}</Label>
    <Label>{t(`Download your tasks, notes and habits ${where} as a file, and restore them from it on any device. Restoring adds what is missing and never deletes anything.`,`نزّل مهامك وملاحظاتك وعاداتك ${where} في ملف، ورجّعها منه على أي جهاز. الاسترجاع بيضيف الناقص وعمره ما بيمسح حاجة.`)}</Label>
    {s.scope === 'guest' && <Notice>{t('Without an account, everything is only on this device: clearing the browser or losing the phone loses it. Download a backup now and then, or sign in to keep it in your account.','من غير حساب، كل حاجة على الجهاز ده بس: لو اتمسح المتصفح أو ضاع الموبايل بتضيع. نزّل نسخة احتياطية من وقت للتاني، أو سجّل دخول علشان تتحفظ في حسابك.')}</Notice>}
    <Button title={t('Download backup','تنزيل نسخة احتياطية')} disabled={busy} onPress={() => void download()}/>
    <Button title={t('Restore from backup','استرجاع من نسخة احتياطية')} secondary disabled={busy} onPress={() => void restore()}/>
    <Label small>{t('Photos and files you attached stay in your account and are not in the file.','الصور والملفات المرفقة بتفضل في حسابك ومش جوه الملف.')}</Label>
    {!!note && <Notice>{note}</Notice>}{!!error && <Notice tone="error">{error}</Notice>}</Card>;
}
