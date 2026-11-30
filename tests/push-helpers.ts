import assert from 'node:assert/strict';
import { fromB64url } from '../server/push.js';

// The browser's side of Web Push, written independently of the server code, for the push tests.
const b64url = (bytes:Uint8Array) => Buffer.from(bytes).toString('base64url');
const hkdf = async (salt:Uint8Array<ArrayBuffer>, ikm:Uint8Array<ArrayBuffer>, info:Uint8Array<ArrayBuffer>, length:number) => new Uint8Array(await crypto.subtle.deriveBits({ name:'HKDF', hash:'SHA-256', salt, info }, await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), length * 8));
/** A browser's keys, as PushSubscription.toJSON().keys gives them. */
export async function browserKeys() {
  const keys = await crypto.subtle.generateKey({ name:'ECDH', namedCurve:'P-256' }, true, ['deriveBits']) as CryptoKeyPair;
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return { keys, p256dh:b64url(new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey))), auth:b64url(auth) };
}
/** What the browser does with a push (RFC 8291). */
export async function browserDecrypt(body:Uint8Array, browser:Awaited<ReturnType<typeof browserKeys>>) {
  const salt = body.slice(0, 16), idlen = body[20]!, asPublic = body.slice(21, 21 + idlen), cipher = body.slice(21 + idlen);
  const uaPublic = fromB64url(browser.p256dh), te = new TextEncoder();
  const serverKey = await crypto.subtle.importKey('raw', asPublic, { name:'ECDH', namedCurve:'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name:'ECDH', public:serverKey }, browser.keys.privateKey, 256));
  const ikm = await hkdf(fromB64url(browser.auth), shared, new Uint8Array([...te.encode('WebPush: info\0'), ...uaPublic, ...asPublic]), 32);
  const cek = await hkdf(salt, ikm, te.encode('Content-Encoding: aes128gcm\0'), 16), nonce = await hkdf(salt, ikm, te.encode('Content-Encoding: nonce\0'), 12);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name:'AES-GCM', iv:nonce }, await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']), cipher));
  assert.equal(plain[plain.length - 1], 2, 'last-record delimiter');
  assert.equal(new DataView(body.buffer, body.byteOffset).getUint32(16), 4096, 'record size');
  return new TextDecoder().decode(plain.slice(0, -1));
}
/** A VAPID key pair in the form the server keeps it. */
export async function vapidKeys() {
  const pair = await crypto.subtle.generateKey({ name:'ECDSA', namedCurve:'P-256' }, true, ['sign']) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  return { publicKey:b64url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))), privateKey:jwk.d!, subject:'https://pa.example' };
}
export { b64url };
