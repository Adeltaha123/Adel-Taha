import { fromLegacyItems, type Transfer } from '../../../shared/legacy';

// The old address (GitHub Pages) forwards here with what its browser storage held, in the link's #fragment, which
// never leaves the device. Those items join this device's offline records (never replacing one already here);
// signing in and choosing "Copy them here" in Account then adds them to the account. Runs before the app loads
// its storage. Returns how many items were added.
const KEY = 'mypa_expo_v1';
// Only the old address's forwarding page may hand data over. Anyone can make a #transfer= link, and opening one
// from elsewhere must not plant tasks or notes, or set a PIN the person doesn't know and lock them out.
const OLD_ORIGIN = 'https://adeltaha123.github.io';
const PIN_FORMAT = /^[0-9A-Za-z]{1,64}:[0-9a-f]{64}$/; // salt:sha256, as written by platform/lock.ts.
async function decode(kind: string, data: string) {
  const bytes = Uint8Array.from(atob(data.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  const raw = kind === 'g' ? new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()) : bytes;
  return JSON.parse(new TextDecoder().decode(raw)) as Transfer;
}
function fromOldAddress() {
  try { return new URL(document.referrer).origin === OLD_ORIGIN; } catch { return false; }
}
type Plain = Record<string, unknown>;
/** The old Expo site's offline records, checked like the first web app's: malformed ones are skipped, voice notes
 * become notes with their transcript, and fields the checks don't cover are kept as they were. */
function checkedGuest(guest: unknown): Record<string, Plain> {
  if (!guest || typeof guest !== 'object' || Array.isArray(guest)) return {};
  const entries = Object.entries(guest as Record<string, unknown>);
  const checked = fromLegacyItems(entries);
  const out = Object.fromEntries(Object.entries(checked).map(([id, record]) => {
    // An ID longer than 120 characters was shortened by the check, so it has no original under its new ID.
    const original = (guest as Record<string, Plain | undefined>)[id];
    return [id, original?.kind === record.kind ? { ...original, ...record } : record];
  }));
  // Saved assistant chats come along too, with only well-formed messages.
  for (const [id, record] of entries) {
    const chat = record as { kind?:unknown; messages?:unknown } | null;
    if (!/^[a-zA-Z0-9_-]{1,120}$/.test(id) || chat?.kind !== 'conversation' || !Array.isArray(chat.messages)) continue;
    const messages = chat.messages.filter((m): m is { id:string; role:'user'|'assistant'; content:string } => !!m && typeof m === 'object' && typeof (m as Plain).id === 'string' && ['user','assistant'].includes((m as Plain).role as string) && typeof (m as Plain).content === 'string')
      .slice(-100).map(m => ({ id:m.id.slice(0, 120), role:m.role, content:m.content.slice(0, 12000) }));
    if (messages.length) out[id] = { id, kind:'conversation', messages };
  }
  return out;
}
export async function applyTransfer() {
  const match = /^#transfer=([gj])([A-Za-z0-9_-]+)$/.exec(window.location.hash);
  if (!match) return 0;
  window.history.replaceState(null, '', window.location.pathname + window.location.search);
  if (!fromOldAddress()) return 0;
  try {
    const transfer = await decode(match[1]!, match[2]!);
    if (transfer?.v !== 1) return 0;
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') ?? { scopes:{}, language:transfer.language === 'en' ? 'en' : 'ar', focusEnd:null };
    const guest = saved.scopes.guest ?? (saved.scopes.guest = { records:{}, baseline:{}, conflicts:[] });
    const incoming = { ...fromLegacyItems(transfer.legacy), ...checkedGuest(transfer.guest) };
    let added = 0;
    for (const [id, record] of Object.entries(incoming)) {
      if (Object.prototype.hasOwnProperty.call(guest.records, id)) continue;
      const { assigneeId: _, ...own } = record; // Assignments belonged to a team, not this device.
      guest.records[id] = { ...own, id }; added++;
    }
    if (added) localStorage.setItem(KEY, JSON.stringify(saved));
    if (typeof transfer.pin === 'string' && PIN_FORMAT.test(transfer.pin) && !localStorage.getItem('mypa_pin')) localStorage.setItem('mypa_pin', transfer.pin);
    return added;
  } catch { return 0; }
}
