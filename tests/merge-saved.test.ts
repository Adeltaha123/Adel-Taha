import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeSaved, type Saved } from '../mobile/src/data/merge-saved.js';

const t = (id:string, title = id) => ({ id, kind:'task', title });
const saved = (records:Record<string,Record<string,unknown>>, extra:Partial<Saved> = {}):Saved =>
  ({ scopes:{ guest:{ records, baseline:{}, conflicts:[] } }, language:'en', focusEnd:null, ...extra });
const clone = (value:Saved) => JSON.parse(JSON.stringify(value)) as Saved;

test('two tabs saving different items at the same moment keep both edits', () => {
  const base = saved({ a:t('a'), b:t('b'), c:t('c') });
  const mine = clone(base), theirs = clone(base);
  mine.scopes.guest!.records.a = t('a', 'edited here'); delete mine.scopes.guest!.records.c; mine.scopes.guest!.records.new1 = t('new1');
  theirs.scopes.guest!.records.b = t('b', 'edited there'); theirs.scopes.guest!.records.new2 = t('new2');
  const merged = mergeSaved(base, mine, theirs, 'guest').scopes.guest!.records;
  assert.deepEqual(Object.keys(merged).sort(), ['a', 'b', 'new1', 'new2']);
  assert.equal(merged.a!.title, 'edited here');
  assert.equal(merged.b!.title, 'edited there');
});

test('an item deleted in the other tab goes, unless this tab edited it; nothing from there keeps the same object', () => {
  const base = saved({ a:t('a'), b:t('b') });
  const mine = clone(base), theirs = clone(base);
  delete theirs.scopes.guest!.records.a; delete theirs.scopes.guest!.records.b;
  mine.scopes.guest!.records.b = t('b', 'kept');
  assert.deepEqual(Object.keys(mergeSaved(base, mine, theirs, 'guest').scopes.guest!.records), ['b']);
  // Nothing taken from the other tab: the records object is this tab's own, so the screen and undo stay as they are.
  const unchanged = clone(base); unchanged.scopes.guest!.records.a = t('a', 'mine');
  assert.equal(mergeSaved(base, unchanged, clone(base), 'guest').scopes.guest!.records, unchanged.scopes.guest!.records);
});

test('settings: the tab that changed one wins; sync versions keep the newest; workspaces follow sign-in changes', () => {
  const base = saved({}, { theme:'light' });
  base.scopes['u:w1'] = { records:{ x:t('x') }, baseline:{ x:{ id:'x', version:1, deleted:false, data:t('x') } }, conflicts:['x'] };
  base.scopes['u:left'] = { records:{}, baseline:{}, conflicts:[] };
  const mine = clone(base), theirs = clone(base);
  mine.language = 'ar'; theirs.theme = 'dark';
  theirs.scopes['u:w1']!.baseline.x = { id:'x', version:3, deleted:false, data:t('x') };
  theirs.scopes['u:w1']!.conflicts = [];
  delete theirs.scopes['u:left']; // Left that team in the other tab.
  theirs.scopes['u:new'] = { records:{}, baseline:{}, conflicts:[] };
  const merged = mergeSaved(base, mine, theirs, 'guest');
  assert.equal(merged.language, 'ar');
  assert.equal(merged.theme, 'dark');
  assert.equal(merged.scopes['u:w1']!.baseline.x!.version, 3);
  assert.deepEqual(merged.scopes['u:w1']!.conflicts, []);
  assert.deepEqual(Object.keys(merged.scopes).sort(), ['guest', 'u:new', 'u:w1']);
  // The workspace on screen here stays even if the other tab dropped it.
  assert.ok(mergeSaved(base, mine, theirs, 'u:left').scopes['u:left']);
});
