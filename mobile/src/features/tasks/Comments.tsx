import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import type { Comment } from '../../../../shared/domain';
import { addComment, myRole, remove, useStore } from '../../data/store';
import { Button, Field, Label, useText, useTheme } from '../../app/ui';

const isArabic = (s:string) => /[؀-ۿ]/.test(s);
/** Comments on a task, oldest first. Each is its own record, so people commenting at the same moment never clash. */
export function commentsFor(records:Record<string,Record<string,unknown>>, taskId:string) {
  return (Object.values(records) as unknown as Comment[]).filter(r => r.kind === 'comment' && r.taskId === taskId).sort((a, b) => (a.created ?? 0) - (b.created ?? 0));
}
export function Comments({ taskId }:{ taskId:string }) {
  const s = useStore(), t = useText(), c = useTheme(), [text,setText] = useState(''), [confirm,setConfirm] = useState('');
  const list = commentsFor(s.records, taskId), me = s.session?.user.id ?? 'device', role = myRole(), locale = s.language === 'ar' ? 'ar-EG' : 'en-GB';
  // The name as the team knows the person now, else as it was when they wrote.
  const nameOf = (comment:Comment) => comment.by === me ? t('You','انت') : s.members.find(m => m.id === comment.by)?.name ?? (comment.name || t('Someone','حد'));
  const canDelete = (comment:Comment) => comment.by === me || role === 'owner' || role === 'admin';
  const send = () => { addComment(taskId, text); setText(''); };
  return <View style={{ gap:10 }}>
    <Label>{t('Comments','التعليقات')}{list.length ? ` (${list.length})` : ''}</Label>
    {list.map(comment => { const rtl = isArabic(comment.text);
      return <View key={comment.id} accessibilityLabel={`${nameOf(comment)}: ${comment.text}`} style={{ backgroundColor:comment.by === me ? c.accentSoft : c.sunk,borderRadius:14,padding:12,gap:4 }}>
        <View style={{ flexDirection:'row',justifyContent:'space-between',gap:8 }}>
          <Text style={{ fontWeight:'700',color:c.ink,fontSize:13 }}>{nameOf(comment)}</Text>
          <Text style={{ color:c.muted,fontSize:12 }}>{comment.created ? new Date(comment.created).toLocaleString(locale,{ day:'numeric',month:'short',hour:'2-digit',minute:'2-digit' }) : ''}</Text></View>
        <Text selectable style={{ color:c.ink,fontSize:15,lineHeight:21,textAlign:rtl ? 'right' : 'left',writingDirection:rtl ? 'rtl' : 'ltr' }}>{comment.text}</Text>
        {canDelete(comment) && <Pressable accessibilityRole="button" accessibilityLabel={confirm === comment.id ? t('Confirm deleting the comment','تأكيد حذف التعليق') : t('Delete comment','حذف التعليق')} onPress={() => { if (confirm === comment.id) { remove(comment.id); setConfirm(''); } else setConfirm(comment.id); }} hitSlop={6}>
          <Text style={{ color:c.danger,fontSize:12,fontWeight:'700' }}>{confirm === comment.id ? t('Delete?','حذف؟') : t('Delete','حذف')}</Text></Pressable>}
      </View>; })}
    {!list.length && <Label small>{s.members.length > 1 ? t('No comments yet. Ask a question or share an update with the team.','مفيش تعليقات لسه. اسأل سؤال أو شارك الفريق بالجديد.') : t('No comments yet. Keep notes on how it is going.','مفيش تعليقات لسه. اكتب ملاحظاتك عن سير المهمة.')}</Label>}
    {role !== 'viewer' && <><Field label={t('Write a comment','اكتب تعليق')} value={text} onChangeText={setText} multiline maxLength={2000}/>
      <Button title={t('Post comment','نشر التعليق')} secondary disabled={!text.trim()} onPress={send}/></>}
  </View>;
}
