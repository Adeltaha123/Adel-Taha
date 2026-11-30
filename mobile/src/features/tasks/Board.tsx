import { Pressable, ScrollView, Text, View, useWindowDimensions } from 'react-native';
import type { Task } from '../../../../shared/domain';
import { boardQuadrant, dayKey } from '../../../../shared/productivity';
import { complete, myRole, put, useStore } from '../../data/store';
import { useText, useTheme } from '../../app/ui';

export const STATUSES = [['todo','To do','لسه'],['doing','Doing','شغال عليها']] as const;
type Column = 'todo'|'doing'|'done';
const isArabic = (s:string) => /[؀-ۿ]/.test(s);
export const columnOf = (task:Task):Column => task.done ? 'done' : task.status === 'doing' ? 'doing' : 'todo';
const DONE_SHOWN = 30;

/**
 * The board: To do, Doing and Done columns, side by side on wide screens and scrolled sideways on phones. Each card
 * moves with its buttons (a task that repeats adds its next one when moved to Done, as completing it does).
 */
export function Board({ tasks, comments, onEdit }:{ tasks:Task[]; comments:Map<string,number>; onEdit:(task:Task) => void }) {
  const s = useStore(), t = useText(), c = useTheme(), { width } = useWindowDimensions(), today = dayKey();
  const wide = width >= 820, columnWidth = wide ? undefined : Math.min(300, width - 72), viewer = myRole() === 'viewer';
  const names = new Map(s.members.map(m => [m.id, m.name]));
  const move = (task:Task, to:Column) => {
    if (to === 'done') return complete({ ...task, status:undefined });
    put({ ...task, done:false, doneAt:null, status:to === 'doing' ? 'doing' : undefined, updated:Date.now() });
  };
  const sort = (a:Task, b:Task) => boardQuadrant(a, today) - boardQuadrant(b, today) || (a.due ?? '9999').localeCompare(b.due ?? '9999') || (a.time ?? '99').localeCompare(b.time ?? '99');
  const columns:[Column,string,string,string][] = [['todo','To do','لسه',c.q[2]],['doing','Doing','شغال عليها',c.gold],['done','Done','خلصت',c.accent]];
  const action = (task:Task, to:Column, en:string, ar:string, primary = false) => <Pressable key={to} accessibilityRole="button" accessibilityLabel={`${t(en,ar)}: ${task.title}`} disabled={viewer} onPress={() => move(task, to)} hitSlop={4}
    style={({ pressed }) => ({ paddingHorizontal:12,paddingVertical:7,borderRadius:10,backgroundColor:primary ? c.accent : c.accentSoft,opacity:viewer ? 0.4 : pressed ? 0.8 : 1 })}>
    <Text style={{ color:primary ? c.onAccent : c.accent,fontWeight:'700',fontSize:13 }}>{t(en,ar)}</Text></Pressable>;
  const card = (task:Task) => { const column = columnOf(task), rtl = isArabic(task.title), count = comments.get(task.id) ?? 0, who = task.assigneeId ? names.get(task.assigneeId) : undefined;
    return <View key={task.id} style={{ backgroundColor:c.surface,borderRadius:14,borderWidth:1,borderColor:c.line,borderStartWidth:4,borderStartColor:c.q[boardQuadrant(task, today)],padding:12,gap:8 }}>
      <Pressable accessibilityRole="button" accessibilityLabel={`${t('Edit','تعديل')}: ${task.title}`} onPress={() => onEdit(task)} style={{ gap:4 }}>
        <Text style={{ fontSize:15,fontWeight:'600',color:task.done ? c.faint : c.ink,textDecorationLine:task.done ? 'line-through' : 'none',textAlign:rtl ? 'right' : 'left',writingDirection:rtl ? 'rtl' : 'ltr' }}>{task.title}</Text>
        {(!!task.due || !!who || count > 0 || !!task.files?.length) && <Text style={{ fontSize:12,color:!task.done && task.due && task.due < today ? c.q[1] : c.muted }}>
          {[task.due ? `${task.due}${task.time ? ` · ${task.time}` : ''}` : '', who ? `👤 ${who}` : '', count ? `💬 ${count}` : '', task.files?.length ? `📎 ${task.files.length}` : ''].filter(Boolean).join('  ')}</Text>}
      </Pressable>
      <View style={{ flexDirection:'row',flexWrap:'wrap',gap:6 }}>
        {column === 'todo' && <>{action(task,'doing','Start','ابدأ',true)}{action(task,'done','Done','خلصت')}</>}
        {column === 'doing' && <>{action(task,'done','Done','خلصت',true)}{action(task,'todo','Back to To do','رجّعها')}</>}
        {column === 'done' && action(task,'todo','Reopen','افتحها تاني')}
      </View></View>; };
  const content = columns.map(([id,en,ar,color]) => {
    const items = tasks.filter(task => columnOf(task) === id).sort(id === 'done' ? (a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0) : sort);
    const shown = id === 'done' ? items.slice(0, DONE_SHOWN) : items;
    return <View key={id} accessibilityLabel={t(`${en} column`,`عمود ${ar}`)} style={{ width:columnWidth,flex:wide ? 1 : undefined,backgroundColor:c.sunk,borderRadius:18,padding:10,gap:10,borderTopWidth:4,borderTopColor:color }}>
      <View style={{ flexDirection:'row',justifyContent:'space-between',alignItems:'center',paddingHorizontal:4 }}>
        <Text style={{ fontSize:16,fontWeight:'800',color:c.ink }}>{t(en,ar)}</Text><Text style={{ color:c.muted,fontWeight:'700' }}>{items.length}</Text></View>
      {shown.length ? shown.map(card) : <Text style={{ color:c.faint,padding:8 }}>—</Text>}
      {items.length > shown.length && <Text style={{ color:c.muted,fontSize:12,paddingHorizontal:4 }}>{t(`Showing the latest ${DONE_SHOWN}`,`آخر ${DONE_SHOWN} بس`)}</Text>}
    </View>; });
  return wide ? <View style={{ flexDirection:'row',gap:12,alignItems:'flex-start' }}>{content}</View>
    : <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal:-20 }} contentContainerStyle={{ gap:12,paddingHorizontal:20,alignItems:'flex-start' }}>{content}</ScrollView>;
}
