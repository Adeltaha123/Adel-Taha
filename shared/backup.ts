// Backups: everything in one workspace (tasks, notes, habits, voice notes' text, assistant chats, comments) as one
// JSON file the person keeps, and restoring from it. Restoring never deletes anything: it adds what is missing and
// replaces an item only with a newer copy of it. Attachments stay on the server and are not in the file.

export const BACKUP_FORMAT = 'my-pa-backup';
const KINDS = new Set(['task', 'note', 'habit', 'voice', 'conversation', 'comment']);
type Item = Record<string, unknown>;
export interface Backup { format:typeof BACKUP_FORMAT; version:1; exported:string; workspace:string; items:Item[] }

export function makeBackup(records:Record<string, Item>, workspace:string, at = new Date()):Backup {
  const items = Object.values(records).filter(r => KINDS.has(String(r.kind)));
  return { format:BACKUP_FORMAT, version:1, exported:at.toISOString(), workspace, items };
}
/** The file's name: my-pa-backup-2026-11-24.json */
export const backupName = (at = new Date()) => `my-pa-backup-${at.toISOString().slice(0, 10)}.json`;

/** Reads a backup file; throws a readable error for anything that is not one. */
export function readBackup(text:string, ar = false):Backup {
  let value:unknown;
  try { value = JSON.parse(text); } catch { throw new Error(ar ? 'الملف ده مش نسخة احتياطية من My PA.' : 'This file is not a My PA backup.'); }
  const backup = value as Partial<Backup>;
  if (backup?.format !== BACKUP_FORMAT || !Array.isArray(backup.items)) throw new Error(ar ? 'الملف ده مش نسخة احتياطية من My PA.' : 'This file is not a My PA backup.');
  if (backup.version !== 1) throw new Error(ar ? 'النسخة دي من إصدار أحدث من التطبيق. حدّث My PA الأول.' : 'This backup is from a newer version of the app. Update My PA first.');
  const items = backup.items.filter((item):item is Item => !!item && typeof item === 'object' && typeof (item as Item).id === 'string' && /^[a-zA-Z0-9_-]{1,120}$/.test((item as Item).id as string) && KINDS.has(String((item as Item).kind)));
  return { format:BACKUP_FORMAT, version:1, exported:String(backup.exported ?? ''), workspace:String(backup.workspace ?? ''), items };
}
const stamp = (item:Item|undefined) => Number(item?.updated ?? item?.doneAt ?? item?.created ?? 0) || 0;

/** The records after restoring: items not here are added, items here are replaced only by a newer copy. */
export function restoreBackup(records:Record<string, Item>, backup:Backup) {
  const out = { ...records }; let added = 0, updated = 0;
  for (const item of backup.items) {
    const id = item.id as string, current = out[id];
    if (!current) { out[id] = item; added++; }
    else if (current.kind === item.kind && stamp(item) > stamp(current)) { out[id] = item; updated++; }
  }
  return { records:out, added, updated };
}
