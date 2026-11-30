import { CryptoDigestAlgorithm, digestStringAsync, getRandomBytes } from 'expo-crypto';

// The app PIN on phones: a salted SHA-256 hash ("salt:hash"), kept in the Keychain / Keystore (secure.ts), which other
// apps cannot read. pin-hash.web.ts is the browser version, where storage is readable and the hash must be slow.
const hex = (bytes:Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2,'0')).join('');
const digest = (salt:string, pin:string) => digestStringAsync(CryptoDigestAlgorithm.SHA256, `${salt}:${pin}`);
export async function hashPin(pin:string) { const salt = hex(getRandomBytes(16)); return `${salt}:${await digest(salt,pin)}`; }
export async function verifyPin(pin:string, stored:string) {
  const [salt, expected] = stored.split(':');
  return !!salt && !!expected && await digest(salt,pin) === expected;
}
export const needsRehash = (_stored:string) => false;
