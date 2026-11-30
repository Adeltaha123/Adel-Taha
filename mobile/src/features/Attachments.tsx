import { useEffect, useState } from 'react';
import { Image, Pressable, Text, View } from 'react-native';
import type { Attachment } from '../../../shared/domain';
import { myRole, useStore, workspaceId } from '../data/store';
import { deleteFile, fileData, isImage, sizeLabel, uploadFile } from '../data/files';
import { openFile, pickAttachments, pickKinds, type PickKind } from '../platform/files';
import { Button, Icon, Label, Notice, styles, useText, useTheme } from '../app/ui';

const message = (e:unknown) => e instanceof Error ? e.message : String(e);

/** A photo's thumbnail, loaded from the server when it comes into view. */
function Thumb({ workspace, file }:{ workspace:string; file:Attachment }) {
  const c = useTheme(), [uri,setUri] = useState(''), [failed,setFailed] = useState(false);
  useEffect(() => { let live = true; fileData(workspace, file).then(data => { if (live) setUri(`data:${file.type};base64,${data}`); }, () => { if (live) setFailed(true); }); return () => { live = false; }; },[workspace,file.id]);
  return <View style={{ width:64,height:64,borderRadius:10,overflow:'hidden',backgroundColor:c.sunk,alignItems:'center',justifyContent:'center' }}>
    {uri ? <Image source={{ uri }} style={{ width:64,height:64 }} resizeMode="cover" accessibilityIgnoresInvertColors/> : <Text style={{ color:c.faint,fontSize:11 }}>{failed ? '!' : '…'}</Text>}</View>;
}

/**
 * The photos and files on a task or note: open one, remove one, or add more. Attachments live in the account's
 * workspace on the server, so they need sign-in; viewers of a team can open them but not add or remove.
 */
export function Attachments({ files, onChange, compact=false, onRemoved }:{ files:Attachment[]|undefined; onChange:(files:Attachment[]) => void; compact?:boolean;
  /** Instead of deleting a removed file from the server now (an editor that can still be cancelled deletes on save). */
  onRemoved?:(file:Attachment) => void }) {
  const s = useStore(), t = useText(), c = useTheme(), workspace = workspaceId(), list = files ?? [];
  const [busy,setBusy] = useState(''), [error,setError] = useState(''), [confirm,setConfirm] = useState('');
  const canEdit = !!workspace && myRole() !== 'viewer';
  const add = async (kind:PickKind) => {
    if (!workspace) return;
    setError('');
    try {
      const picked = await pickAttachments(kind);
      let next = list;
      for (const [i, file] of picked.entries()) {
        if (next.length >= 20) throw new Error(t('Up to 20 attachments each.','بحد أقصى ٢٠ مرفق لكل واحدة.'));
        setBusy(t(`Uploading ${i + 1} of ${picked.length}…`,`جاري رفع ${i + 1} من ${picked.length}…`));
        next = [...next, await uploadFile(workspace, file, s.language === 'ar')];
        onChange(next);
      }
    } catch (e) { setError(message(e)); } finally { setBusy(''); }
  };
  const open = async (file:Attachment) => { if (!workspace) return; setError(''); try { setBusy(t('Opening…','جاري الفتح…')); await openFile(file.name, file.type, await fileData(workspace, file)); } catch (e) { setError(message(e)); } finally { setBusy(''); } };
  const removeOne = (file:Attachment) => { if (confirm !== file.id) return setConfirm(file.id); setConfirm(''); onChange(list.filter(f => f.id !== file.id)); if (onRemoved) onRemoved(file); else if (workspace) deleteFile(workspace, file.id); };
  if (!workspace) return compact ? null : <Label small>{t('Sign in to attach photos and files.','سجّل الدخول علشان ترفق صور وملفات.')}</Label>;
  const kindTitle = (kind:PickKind) => kind === 'photo' ? t('Add photo','إضافة صورة') : kind === 'camera' ? t('Take photo','التقاط صورة') : pickKinds.length === 1 ? t('Attach file or photo','إرفاق ملف أو صورة') : t('Add file','إضافة ملف');
  return <View style={{ gap:8 }}>
    {!compact && <Label>{t('Attachments','المرفقات')}</Label>}
    {list.map(file => <View key={file.id} style={{ flexDirection:'row',alignItems:'center',gap:10 }}>
      <Pressable accessibilityRole="button" accessibilityLabel={t(`Open ${file.name}`,`فتح ${file.name}`)} onPress={() => void open(file)} style={{ flex:1,flexDirection:'row',alignItems:'center',gap:10 }}>
        {isImage(file) ? <Thumb workspace={workspace} file={file}/> : <View style={{ width:64,height:64,borderRadius:10,backgroundColor:c.accentSoft,alignItems:'center',justifyContent:'center' }}><Icon name="file" size={24} color={c.accent}/></View>}
        <View style={{ flex:1 }}><Text numberOfLines={1} style={{ color:c.ink,fontWeight:'600' }}>{file.name}</Text><Text style={{ color:c.muted,fontSize:12 }}>{sizeLabel(file.size)}</Text></View></Pressable>
      {canEdit && <Pressable accessibilityRole="button" accessibilityLabel={confirm === file.id ? t(`Confirm removing ${file.name}`,`تأكيد حذف ${file.name}`) : t(`Remove ${file.name}`,`حذف ${file.name}`)} onPress={() => removeOne(file)} hitSlop={8}
        style={{ paddingHorizontal:10,paddingVertical:6,borderRadius:10,backgroundColor:confirm === file.id ? c.dangerSoft : 'transparent' }}><Text style={{ color:c.danger,fontWeight:'700' }}>{confirm === file.id ? t('Remove?','حذف؟') : '✕'}</Text></Pressable>}
    </View>)}
    {!!busy && <Label small>{busy}</Label>}
    {!!error && <Notice tone="error">{error}</Notice>}
    {canEdit && list.length < 20 && <View style={styles.row}>{pickKinds.map(kind => <Button key={kind} title={kindTitle(kind)} secondary disabled={!!busy} onPress={() => void add(kind)}/>)}</View>}
  </View>;
}
