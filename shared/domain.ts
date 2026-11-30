/** Contracts for new TypeScript features. Existing JS is migrated incrementally. */
export type Language = 'en' | 'ar';
export type Quadrant = 1 | 2 | 3 | 4;
export type Screen = 'today' | 'calendar' | 'tasks' | 'capture' | 'notes' | 'habits' | 'ask' | 'account' | 'commands' | 'reminders';

interface RecordBase {
  id: string;
  created?: number;
  updated?: number;
  example?: boolean;
}
export interface Task extends RecordBase {
  kind: 'task';
  title: string;
  q: Quadrant;
  done: boolean;
  due?: string | null;
  time?: string | null;
  remind?: number | null;
  top?: boolean;
  doneAt?: number | null;
  delegate?: string | null;
  assigneeId?: string;
  details?: string | null;
  items: Array<{ t: string; done: boolean }>;
  voiceId?: string;
  source?: string;
  said?: string;
  checkInAfter?: number;
  checkInDismissedFor?: string;
  /** How the task repeats; completing it adds the next one (see shared/recurrence.ts). */
  repeat?: Repeat | null;
  /** The first task of a repeating series; every later one shares it. */
  series?: string;
  /** Where an open task is on the board: To do (the default) or Doing. Done tasks are in Done. */
  status?: 'todo' | 'doing';
  /** Photos and files attached to it (stored on the server; see server/files.ts). */
  files?: Attachment[];
}
/** A file attached to a task or note: its contents are on the server, in the record's workspace. */
export interface Attachment { id: string; name: string; type: string; size: number }
/** A comment on a task. Its own record (not part of the task), so people commenting at once never conflict. */
export interface Comment extends RecordBase { kind: 'comment'; taskId: string; text: string; by: string; name: string }
/**
 * daily, weekly, monthly or yearly, every `every` (default 1) of them. weekly may name its weekdays (0 Sunday … 6
 * Saturday; Sun–Thu is the Egyptian work week). monthly and yearly keep `day`, the day of the month they started on,
 * so the 31st falls back to the 30th or 28th in shorter months and returns to the 31st after.
 */
export interface Repeat { kind: 'daily' | 'weekly' | 'monthly' | 'yearly'; every?: number; days?: number[]; day?: number }
export interface Note extends RecordBase {
  kind: 'note';
  type: 'note' | 'journal';
  text: string;
  day?: string;
  files?: Attachment[];
}
export interface Habit extends RecordBase {
  kind: 'habit';
  name: string;
  log: Record<string, boolean>;
}
export interface VoiceNote extends RecordBase {
  kind: 'voice';
  text: string;
  audioId?: string;
  dur?: number;
  organized?: boolean;
  summary?: string;
}
export interface Conversation {id:string;kind:'conversation';messages:Array<{id:string;role:'user'|'assistant';content:string}>;updated?:number;}
