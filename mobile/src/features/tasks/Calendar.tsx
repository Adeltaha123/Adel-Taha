import { useMemo, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import type { Task } from '../../../../shared/domain';
import { addDays, monthDays, tasksByDay, weekDays, type DayItem } from '../../../../shared/calendar';
import { boardQuadrant, dayKey } from '../../../../shared/productivity';
import { complete, put, useStore } from '../../data/store';
import { Chip, IconButton, Label, styles, useText, useTheme } from '../../app/ui';

const isArabic = (s:string) => /[؀-ۿ]/.test(s);
const asDate = (day:string) => new Date(`${day}T12:00:00`);

/**
 * Tasks on a calendar: a month grid (dots for each day's tasks) or a week of days, and the chosen day's tasks below.
 * Repeating tasks also show on their coming dates, faded, and a tap on one opens the task that repeats.
 */
export function CalendarView({ tasks, onEdit, onAdd }:{ tasks:Task[]; onEdit:(task:Task) => void; onAdd:(day:string) => void }) {
  const s = useStore(), t = useText(), c = useTheme(), today = dayKey(), language = s.language, locale = language === 'ar' ? 'ar-EG' : 'en-GB';
  const [view,setView] = useState<'month'|'week'>('month'), [selected,setSelected] = useState(today), [anchor,setAnchor] = useState(today);
  const a = asDate(anchor), days = view === 'month' ? monthDays(a.getFullYear(), a.getMonth(), language) : weekDays(anchor, language);
  const byDay = useMemo(() => tasksByDay(tasks, days[0]!, days[days.length - 1]! > selected ? days[days.length - 1]! : selected), [tasks, days[0], days[days.length - 1], selected]);
  const move = (n:number) => { const next = view === 'month' ? dayKey(new Date(a.getFullYear(), a.getMonth() + n, 1)) : addDays(anchor, 7 * n); setAnchor(next); };
  const title = view === 'month' ? a.toLocaleDateString(locale, { month:'long', year:'numeric' })
    : `${asDate(days[0]!).toLocaleDateString(locale, { day:'numeric', month:'short' })} – ${asDate(days[6]!).toLocaleDateString(locale, { day:'numeric', month:'short' })}`;
  const toggle = (task:Task) => task.done ? put({ ...task, done:false, doneAt:null }) : complete(task);
  const row = ({ task, projected }:DayItem, day:string) => { const rtl = isArabic(task.title);
    return <View key={`${task.id}-${day}`} style={{ flexDirection:'row',alignItems:'center',gap:10,opacity:projected ? 0.55 : 1,backgroundColor:c.surface,borderRadius:12,borderWidth:1,borderColor:c.line,borderStartWidth:4,borderStartColor:c.q[boardQuadrant(task, today)],padding:10 }}>
      {!projected && <Pressable accessibilityRole="button" accessibilityLabel={task.done ? t('Reopen','إعادة فتح') : t('Complete','إنجاز')} onPress={() => toggle(task)} hitSlop={8}>
        <View style={{ width:20,height:20,borderRadius:6,borderWidth:2,borderColor:task.done ? c.accent : c.faint,backgroundColor:task.done ? c.accent : 'transparent' }}/></Pressable>}
      <Pressable accessibilityRole="button" accessibilityLabel={`${t('Edit','تعديل')}: ${task.title}`} onPress={() => onEdit(task)} style={{ flex:1 }}>
        <Text style={{ color:task.done ? c.faint : c.ink,textDecorationLine:task.done ? 'line-through' : 'none',fontSize:15,textAlign:rtl ? 'right' : 'left',writingDirection:rtl ? 'rtl' : 'ltr' }}>{task.title}</Text>
        <Text style={{ color:c.muted,fontSize:12 }}>{[task.time ?? '', projected ? t('↻ repeats','↻ بتتكرر') : ''].filter(Boolean).join(' · ')}</Text></Pressable></View>; };
  const header = (day:string) => asDate(day).toLocaleDateString(locale, { weekday:'short' });
  const selectedItems = byDay.get(selected) ?? [];
  return <View style={{ gap:12 }}>
    <View style={[styles.row,{ justifyContent:'space-between',flexWrap:'nowrap' }]}>
      <IconButton icon="back" size={40} label={view === 'month' ? t('Previous month','الشهر اللي فات') : t('Previous week','الأسبوع اللي فات')} onPress={() => move(-1)}/>
      <Text accessibilityRole="header" style={{ flex:1,textAlign:'center',fontSize:18,fontWeight:'800',color:c.ink }}>{title}</Text>
      <IconButton icon="forward" size={40} label={view === 'month' ? t('Next month','الشهر الجاي') : t('Next week','الأسبوع الجاي')} onPress={() => move(1)}/></View>
    <View style={[styles.row,{ justifyContent:'center' }]}>
      <Chip title={t('Month','شهر')} active={view === 'month'} onPress={() => setView('month')}/><Chip title={t('Week','أسبوع')} active={view === 'week'} onPress={() => setView('week')}/>
      <Chip title={t('Today','النهاردة')} active={false} onPress={() => { setAnchor(today); setSelected(today); }}/></View>
    {view === 'month' ? <View style={{ gap:4 }}>
      <View style={{ flexDirection:'row' }}>{days.slice(0, 7).map(day => <Text key={day} style={{ flex:1,textAlign:'center',color:c.muted,fontSize:12,fontWeight:'700' }}>{header(day)}</Text>)}</View>
      {Array.from({ length:days.length / 7 }, (_, w) => <View key={w} style={{ flexDirection:'row',gap:4 }}>{days.slice(w * 7, w * 7 + 7).map(day => {
        const items = byDay.get(day) ?? [], open = items.filter(i => !i.task.done), on = day === selected, inMonth = asDate(day).getMonth() === a.getMonth();
        return <Pressable key={day} accessibilityRole="button" accessibilityState={{ selected:on }} accessibilityLabel={`${asDate(day).toLocaleDateString(locale, { weekday:'long', day:'numeric', month:'long' })}: ${open.length} ${t('open','مفتوحة')}`} onPress={() => setSelected(day)}
          style={{ flex:1,minHeight:54,borderRadius:12,paddingVertical:6,alignItems:'center',gap:4,backgroundColor:on ? c.accent : day === today ? c.accentSoft : c.surface,borderWidth:1,borderColor:on ? c.accent : c.line,opacity:inMonth ? 1 : 0.45 }}>
          <Text style={{ fontSize:15,fontWeight:day === today || on ? '800' : '500',color:on ? c.onAccent : c.ink }}>{asDate(day).toLocaleDateString(locale, { day:'numeric' })}</Text>
          <View style={{ flexDirection:'row',gap:2,flexWrap:'wrap',justifyContent:'center',paddingHorizontal:2 }}>
            {open.slice(0, 3).map(({ task, projected }, i) => <View key={i} style={{ width:6,height:6,borderRadius:3,backgroundColor:projected ? 'transparent' : on ? c.onAccent : c.q[boardQuadrant(task, today)],borderWidth:projected ? 1 : 0,borderColor:on ? c.onAccent : c.muted }}/>)}
            {open.length > 3 && <Text style={{ fontSize:9,color:on ? c.onAccent : c.muted }}>+{open.length - 3}</Text>}</View>
        </Pressable>; })}</View>)}
    </View>
    : <View style={{ gap:10 }}>{days.map(day => { const items = byDay.get(day) ?? [];
      return <View key={day} style={{ gap:6 }}>
        <Pressable accessibilityRole="button" onPress={() => setSelected(day)}><Text style={{ fontWeight:'800',color:day === today ? c.accent : c.ink }}>{asDate(day).toLocaleDateString(locale, { weekday:'long', day:'numeric', month:'short' })}{day === today ? ` · ${t('Today','النهاردة')}` : ''}</Text></Pressable>
        {items.length ? items.map(item => row(item, day)) : <Text style={{ color:c.faint }}>—</Text>}</View>; })}</View>}
    {view === 'month' && <View style={{ gap:8 }}>
      <View style={[styles.row,{ justifyContent:'space-between' }]}><Label strong>{asDate(selected).toLocaleDateString(locale, { weekday:'long', day:'numeric', month:'long' })}</Label>
        <Chip title={t('+ Add task','+ مهمة')} active={false} onPress={() => onAdd(selected)}/></View>
      {selectedItems.length ? selectedItems.map(item => row(item, selected)) : <Label small>{t('Nothing on this day.','مفيش حاجة اليوم ده.')}</Label>}</View>}
  </View>;
}
