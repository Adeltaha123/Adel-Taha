import { SignJWT, importJWK } from 'jose';
import type { Db } from './db.js';

// Push notifications from the server: Web Push (RFC 8030) for the website, encrypted per RFC 8291 (aes128gcm) and
// signed with VAPID (RFC 8292); Expo's push service for the phone apps. Runs on Cloudflare Workers and Node alike
// (WebCrypto only). A subscription the push service reports as gone is deleted.

export type PushMessage = { title:string; body:string; url?:string; tag?:string };
export type Vapid = { publicKey:string; privateKey:string; subject:string };
export interface PushOptions { vapid?:Vapid; fetch?:typeof fetch }
type Subscription = { id:string; user_id:string; kind:'web'|'expo'; endpoint:string; p256dh:string|null; auth:string|null; language:string; tz:string };

type Bytes = Uint8Array<ArrayBuffer>; // What WebCrypto accepts.
const enc = new TextEncoder();
const b64url = (bytes:Uint8Array) => { let s = ''; for (const b of bytes) s += String.fromCharCode(b); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
export const fromB64url = (value:string):Bytes => Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=')), c => c.charCodeAt(0));
const concat = (...parts:Uint8Array[]):Bytes => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let i = 0; for (const p of parts) { out.set(p, i); i += p.length; } return out; };
const hkdf = async (salt:Bytes, ikm:Bytes, info:Bytes, length:number) => new Uint8Array(await crypto.subtle.deriveBits({ name:'HKDF', hash:'SHA-256', salt, info }, await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), length * 8));

/** The push services browsers use. Subscriptions elsewhere are refused, so the server never posts to an address a
 * user made up (an internal service, say). */
const PUSH_HOSTS = ['fcm.googleapis.com', 'push.services.mozilla.com', 'push.apple.com', 'notify.windows.com'];
export function allowedEndpoint(endpoint:string) {
  try { const url = new URL(endpoint); return url.protocol === 'https:' && !url.username && !url.port && PUSH_HOSTS.some(h => url.hostname === h || url.hostname.endsWith(`.${h}`)); } catch { return false; }
}
/** An Expo push token, as phones get from expo-notifications. */
export const EXPO_TOKEN = /^(?:Exponent|Expo)PushToken\[[A-Za-z0-9_-]{10,200}\]$/;

/** RFC 8291: the payload encrypted for one browser, as the request body (aes128gcm, one record). */
export async function encryptPayload(payload:Uint8Array, p256dh:string, auth:string, salt:Bytes = crypto.getRandomValues(new Uint8Array(16)), serverKeys?:CryptoKeyPair) {
  const uaPublic = fromB64url(p256dh), authSecret = fromB64url(auth);
  const keys = serverKeys ?? await crypto.subtle.generateKey({ name:'ECDH', namedCurve:'P-256' }, true, ['deriveBits']) as CryptoKeyPair;
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name:'ECDH', namedCurve:'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name:'ECDH', public:uaKey }, keys.privateKey, 256));
  const ikm = await hkdf(authSecret, shared, concat(enc.encode('WebPush: info\0'), uaPublic, asPublic), 32);
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name:'AES-GCM', iv:nonce }, key, concat(payload, new Uint8Array([2]))));
  const header = new Uint8Array(21 + asPublic.length);
  header.set(salt, 0); new DataView(header.buffer).setUint32(16, 4096); header[20] = asPublic.length; header.set(asPublic, 21);
  return concat(header, cipher);
}
/** RFC 8292: the VAPID Authorization header for one push service. */
export async function vapidHeader(endpoint:string, vapid:Vapid, now = Date.now()) {
  const pub = fromB64url(vapid.publicKey);
  const key = await importJWK({ kty:'EC', crv:'P-256', x:b64url(pub.slice(1, 33)), y:b64url(pub.slice(33, 65)), d:vapid.privateKey }, 'ES256');
  const jwt = await new SignJWT({ sub:vapid.subject }).setProtectedHeader({ typ:'JWT', alg:'ES256' }).setAudience(new URL(endpoint).origin).setExpirationTime(Math.floor(now / 1000) + 12 * 3600).sign(key);
  return `vapid t=${jwt}, k=${vapid.publicKey}`;
}

export function vapidFromEnv():Vapid|undefined {
  const { VAPID_PUBLIC_KEY:publicKey, VAPID_PRIVATE_KEY:privateKey, VAPID_SUBJECT:subject } = process.env;
  return publicKey && privateKey ? { publicKey, privateKey, subject:subject || 'https://mypa-api.mohamed-tamer.workers.dev' } : undefined;
}

/** Sends one message, built per subscription's language, to every device of the given users. Never throws. */
export async function notify(db:Db, userIds:string[], message:(language:'en'|'ar') => PushMessage, options:PushOptions = {}) {
  const ids = [...new Set(userIds)].slice(0, 50);
  if (!ids.length) return { sent:0, failed:0 };
  const transport = options.fetch ?? fetch, vapid = options.vapid ?? vapidFromEnv();
  const subs = await db.all<Subscription>(`SELECT * FROM push_subscriptions WHERE user_id IN (${ids.map(() => '?').join(',')})`, ...ids);
  let sent = 0, failed = 0;
  const gone = async (id:string) => { await db.run('DELETE FROM push_subscriptions WHERE id=?', id).catch(() => {}); };
  await Promise.all(subs.map(async sub => {
    const m = message(sub.language === 'en' ? 'en' : 'ar');
    try {
      if (sub.kind === 'web') {
        if (!vapid || !sub.p256dh || !sub.auth) { failed++; return; }
        const body = await encryptPayload(enc.encode(JSON.stringify(m)), sub.p256dh, sub.auth);
        const r = await transport(sub.endpoint, { method:'POST', body, headers:{ Authorization:await vapidHeader(sub.endpoint, vapid), 'Content-Encoding':'aes128gcm', 'Content-Type':'application/octet-stream', TTL:'86400', Urgency:'normal' }, signal:AbortSignal.timeout(10_000) });
        if (r.status === 404 || r.status === 410) { await gone(sub.id); failed++; } else if (r.ok) sent++; else failed++;
      } else {
        const r = await transport('https://exp.host/--/api/v2/push/send', { method:'POST', headers:{ 'Content-Type':'application/json', Accept:'application/json' },
          body:JSON.stringify([{ to:sub.endpoint, title:m.title, body:m.body, sound:'default', data:{ url:m.url ?? '/', mypaPush:true } }]), signal:AbortSignal.timeout(10_000) });
        const result = await r.json().catch(() => ({})) as { data?:{ status?:string; details?:{ error?:string } }[] };
        const ticket = result.data?.[0];
        if (ticket?.details?.error === 'DeviceNotRegistered') { await gone(sub.id); failed++; } else if (r.ok && ticket?.status === 'ok') sent++; else failed++;
      }
    } catch { failed++; }
  }));
  return { sent, failed };
}
