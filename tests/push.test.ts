import assert from 'node:assert/strict';
import { test } from 'node:test';
import { importJWK, jwtVerify } from 'jose';
import { allowedEndpoint, encryptPayload, EXPO_TOKEN, fromB64url, vapidHeader } from '../server/push.js';
import { b64url, browserDecrypt, browserKeys, vapidKeys } from './push-helpers.js';

test('a push message is encrypted so that only the subscribed browser can read it (RFC 8291)', async () => {
  const browser = await browserKeys();
  const message = JSON.stringify({ title:'Hala assigned you a task', body:'«ابعت العرض»' });
  const body = await encryptPayload(new TextEncoder().encode(message), browser.p256dh, browser.auth);
  assert.equal(await browserDecrypt(body, browser), message);
  // Another browser's keys cannot read it.
  await assert.rejects(browserDecrypt(body, await browserKeys()));
  // Each message uses a fresh key and salt, so the same text never looks the same twice.
  assert.notDeepEqual(await encryptPayload(new TextEncoder().encode(message), browser.p256dh, browser.auth), body);
});

test('the encryption matches the worked example in RFC 8291 (Appendix A), byte for byte', async () => {
  const asPublic = fromB64url('BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8');
  const jwk = { kty:'EC', crv:'P-256', x:b64url(asPublic.slice(1, 33)), y:b64url(asPublic.slice(33, 65)) };
  const serverKeys = {
    privateKey:await crypto.subtle.importKey('jwk', { ...jwk, d:'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw' }, { name:'ECDH', namedCurve:'P-256' }, true, ['deriveBits']),
    publicKey:await crypto.subtle.importKey('raw', asPublic, { name:'ECDH', namedCurve:'P-256' }, true, []),
  } as CryptoKeyPair;
  const body = await encryptPayload(new TextEncoder().encode('When I grow up, I want to be a watermelon'),
    'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', 'BTBZMqHH6r4Tts7J_aSIgg', fromB64url('DGv6ra1nlYgDCS1FRnbzlw'), serverKeys);
  assert.equal(b64url(body), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});

test('each push carries a VAPID signature the push service can check against the public key (RFC 8292)', async () => {
  const vapid = await vapidKeys(), now = Date.now();
  const header = await vapidHeader('https://fcm.googleapis.com/fcm/send/abc', vapid, now);
  const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(header)!;
  assert.equal(k, vapid.publicKey);
  const pub = fromB64url(vapid.publicKey);
  const key = await importJWK({ kty:'EC', crv:'P-256', x:b64url(pub.slice(1, 33)), y:b64url(pub.slice(33, 65)) }, 'ES256');
  const { payload } = await jwtVerify(jwt!, key, { audience:'https://fcm.googleapis.com' });
  assert.equal(payload.sub, 'https://pa.example');
  assert.ok(payload.exp! > now / 1000 && payload.exp! <= now / 1000 + 24 * 3600); // At most 24 hours, as the spec requires.
});

test('subscriptions are only accepted for the real push services, and phone tokens only in Expo\'s format', () => {
  for (const good of ['https://fcm.googleapis.com/fcm/send/abc', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://web.push.apple.com/QF', 'https://wns2-par02p.notify.windows.com/w/?token=1'])
    assert.equal(allowedEndpoint(good), true, good);
  for (const bad of ['http://fcm.googleapis.com/x', 'https://evil.example/fcm.googleapis.com', 'https://fcm.googleapis.com.evil.example/x', 'https://127.0.0.1/x', 'https://user:pw@fcm.googleapis.com/x', 'https://fcm.googleapis.com:8443/x', 'not a url'])
    assert.equal(allowedEndpoint(bad), false, bad);
  assert.match('ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]', EXPO_TOKEN);
  assert.doesNotMatch('https://exp.host/evil', EXPO_TOKEN);
});
