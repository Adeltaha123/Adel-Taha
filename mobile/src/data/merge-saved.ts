import { mutationsFor, type Baseline, type Records } from '../../../shared/sync';
import type { BriefingSettings } from '../../../shared/briefing';

// Everything the app keeps on the device, under one storage key (mypa_expo_v1). On the website several tabs share it.
/** refused: records the server could not accept, as they were when refused (JSON); not resent until they change. */
export type Scope = { records:Records; baseline:Baseline; conflicts:string[]; refused?:Record<string,string> };
export type Theme = 'system'|'light'|'dark';
export type Saved = { scopes:Record<string,Scope>; language:'en'|'ar'; focusEnd:number|null; activeScope?:string; theme?:Theme; assistantName?:string; briefing?:BriefingSettings };
export const validSaved = (value:unknown):value is Saved => !!(value as Saved)?.scopes?.guest && ['en','ar'].includes((value as Saved).language);

// When another tab saved since this one last read or wrote, the two are merged per item instead of one replacing the
// other: `base` is what this tab last knew to be stored, `mine` what it holds now, `theirs` what is stored now. Each
// item (task, note, setting) this tab changed since `base` keeps this tab's version; every other item takes the
// stored one. So two tabs editing different items at the same moment both keep their edits; the same item edited in
// both keeps the edit saved last, as it would on one device. Without a known base, this tab's items win.
const same = (a:unknown, b:unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
const pick = <T,>(base:T, mine:T, theirs:T) => same(mine, base) ? theirs : mine;

/** Per key: this tab's value if it changed it, else the stored one. Returns `mine` itself when nothing came from `theirs`. */
function mergeMap<V>(base:Record<string,V>|undefined, mine:Record<string,V>, theirs:Record<string,V>) {
  const out:Record<string,V> = {}; let fromTheirs = false;
  for (const key of new Set([...Object.keys(mine), ...Object.keys(theirs)])) {
    const value = base && same(mine[key], base[key]) ? theirs[key] : (key in mine ? mine[key] : base ? undefined : theirs[key]);
    if (value !== undefined) out[key] = value as V;
    if (value !== mine[key] && !same(value, mine[key])) fromTheirs = true;
  }
  return fromTheirs ? out : mine;
}
/** A set: what the other tab has, plus what this tab added and minus what it removed since `base`. */
function mergeSet(base:string[]|undefined, mine:string[], theirs:string[]) {
  const before = new Set(base ?? []), now = new Set(mine);
  const out = new Set(theirs.filter(id => !(before.has(id) && !now.has(id))));
  for (const id of mine) if (!before.has(id)) out.add(id);
  return [...out];
}
function mergeScope(base:Scope|undefined, mine:Scope, theirs:Scope):Scope {
  const baseline = { ...theirs.baseline };
  for (const [id, entry] of Object.entries(mine.baseline)) if ((baseline[id]?.version ?? -1) < entry.version) baseline[id] = entry;
  return { records:mergeMap(base?.records, mine.records, theirs.records), baseline, conflicts:mergeSet(base?.conflicts, mine.conflicts, theirs.conflicts),
    refused:mergeMap(base?.refused, mine.refused ?? {}, theirs.refused ?? {}) };
}
/** `current`: the workspace this tab shows, which it keeps even if the other tab no longer has it. */
export function mergeSaved(base:Saved|null, mine:Saved, theirs:Saved, current:string):Saved {
  const scopes:Record<string,Scope> = {};
  for (const key of new Set([...Object.keys(mine.scopes), ...Object.keys(theirs.scopes)])) {
    const m = mine.scopes[key], t = theirs.scopes[key], b = base?.scopes[key];
    if (m && t) scopes[key] = mergeScope(b, m, t);
    // Only the other tab has it: new there, or removed here (signed out of it, left the team, deleted the account).
    else if (t) { if (!b) scopes[key] = t; }
    // Only this tab has it: new here, or removed there; then kept only with changes not yet synced, or on screen here.
    else if (m && (!b || key === current || mutationsFor(m.records, m.baseline, m.conflicts).length)) scopes[key] = m;
  }
  const scalar = <K extends 'language'|'focusEnd'|'theme'|'assistantName'|'briefing'>(key:K) => base ? pick(base[key], mine[key], theirs[key]) : theirs[key];
  const merged:Saved = { scopes, language:scalar('language'), focusEnd:scalar('focusEnd'), activeScope:mine.activeScope, theme:scalar('theme'), assistantName:scalar('assistantName'), briefing:scalar('briefing') };
  for (const key of ['activeScope','theme','assistantName','briefing'] as const) if (merged[key] === undefined) delete merged[key];
  return merged;
}
