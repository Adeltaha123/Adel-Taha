import { useState } from 'react';
import { ScrollView } from 'react-native';
import { randomUUID } from 'expo-crypto';
import type { Task } from '../../../shared/domain';
import { parseCommand, type Command } from '../../../shared/commands';
import { complete, put, useStore } from '../data/store';
import { repeatLabel } from '../../../shared/recurrence';
import { clashWarning, scheduleClashes } from '../../../shared/conflicts';
import { Button, Card, Field, Label, Notice, styles, useText } from '../app/ui';
export function Commands() {
  const s = useStore(),t = useText(),[text,setText] = useState(''),[command,setCommand] = useState<Command|null>(null),[error,setError] = useState('');
  return <ScrollView contentContainerStyle={styles.content}><Label big>{t('Quick commands','أوامر سريعة')}</Label><Label>{t('Try: Add call Ahmed tomorrow at 3 pm · Complete call Ahmed · Note budget approved','جرّب: أضف اتصال بأحمد بكرة الساعة ٣ م · خلّصت اتصال بأحمد · ملاحظة تمت الموافقة')}</Label>
    <Field label={t('Command','الأمر')} value={text} onChangeText={value => { setText(value); setCommand(null); setError(''); }} multiline/>
    <Button title={t('Preview','معاينة')} onPress={() => { try { setCommand(parseCommand(text,Object.values(s.records).filter(r => r.kind === 'task') as unknown as Task[])); setError(''); } catch (e) { setCommand(null); setError((e as Error).message); } }}/>
    {!!error && <Label>{error}</Label>}{command && <Card><Label>{command.kind === 'note' ? command.text : command.title}</Label>{command.kind === 'add' && <Label>{command.due} {command.time}{command.repeat ? ` · ↻ ${repeatLabel(command.repeat,s.language)}` : ''}</Label>}{command.kind === 'add' && (() => { const clash = clashWarning(scheduleClashes(command,Object.values(s.records).filter(r => r.kind === 'task') as unknown as Task[]),s.language); return clash ? <Notice tone="error">{clash}</Notice> : null; })()}<Button title={t('Apply command','تنفيذ الأمر')} onPress={() => {
      const base = { id:randomUUID(),created:Date.now() };
      if (command.kind === 'add') put({ ...base,kind:'task',title:command.title,due:command.due,time:command.time,q:2,done:false,items:[],...(command.repeat ? { repeat:command.repeat } : {}) });
      else if (command.kind === 'note') put({ ...base,kind:'note',type:'note',text:command.text });
      else if (s.records[command.id]) complete({ ...s.records[command.id],id:command.id } as unknown as Task); // A repeating task also gets its next one.
      setText(''); setCommand(null);
    }}/></Card>}
  </ScrollView>;
}
