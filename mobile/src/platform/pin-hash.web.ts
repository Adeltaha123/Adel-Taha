// The app PIN in a browser. Browser storage can be read by anyone with the device and its developer tools, and there
// are only 10,000 four-digit PINs, so a quick hash (one SHA-256, as before) could be reversed instantly. PBKDF2 with
// many rounds makes each guess cost real time; it still cannot make a 4-digit PIN strong, so on the website the PIN
// keeps the app private from people nearby rather than protecting against someone who has the device itself.
const ROUNDS = 300_000;
const hex = (bytes:Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2,'0')).join('');
const bytesOf = (value:string) => Uint8Array.from(value.match(/../g) ?? [], h => parseInt(h, 16));
async function derive(pin:string, salt:string, rounds:number) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  return hex(new Uint8Array(await crypto.subtle.deriveBits({ name:'PBKDF2', hash:'SHA-256', salt:bytesOf(salt), iterations:rounds }, key, 256)));
}
/** Stored as pbkdf2$<rounds>$<salt hex>$<hash hex>. */
export async function hashPin(pin:string) {
  const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
  return `pbkdf2$${ROUNDS}$${salt}$${await derive(pin, salt, ROUNDS)}`;
}
/** Checks a PIN against this format or the earlier "salt:sha256" one (also what the old address hands over). */
export async function verifyPin(pin:string, stored:string) {
  if (stored.startsWith('pbkdf2$')) {
    const [, rounds, salt, expected] = stored.split('$');
    return !!salt && !!expected && Number(rounds) > 0 && await derive(pin, salt, Number(rounds)) === expected;
  }
  const [salt, expected] = stored.split(':');
  if (!salt || !expected) return false;
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${salt}:${pin}`)))) === expected;
}
/** An older or weaker hash is replaced after the next correct PIN. */
export const needsRehash = (stored:string) => { const [kind, rounds] = stored.split('$'); return kind !== 'pbkdf2' || Number(rounds) < ROUNDS; };
