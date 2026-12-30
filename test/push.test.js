import test from 'node:test';
import assert from 'node:assert/strict';
import { authorization, b64u, createVapid, encrypt, unb64u, validSubscription } from '../worker/src/push.js';

const keys = {
  p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
};

test('encryption matches the example in RFC 8291', async () => {
  const pub = 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8';
  const raw = unb64u(pub);
  const EC = { name: 'ECDH', namedCurve: 'P-256' };
  const jwk = {
    kty: 'EC', crv: 'P-256', x: b64u(raw.slice(1, 33)), y: b64u(raw.slice(33)),
    d: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  };
  const pair = {
    privateKey: await crypto.subtle.importKey('jwk', jwk, EC, true, ['deriveBits']),
    publicKey: await crypto.subtle.importKey('raw', raw, EC, true, []),
  };
  const body = await encrypt('When I grow up, I want to be a watermelon', keys, { pair, salt: unb64u('DGv6ra1nlYgDCS1FRnbzlw') });
  assert.equal(b64u(body), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});

test('VAPID token is signed by the published key for the right service', async () => {
  const vapid = await createVapid();
  const header = await authorization(vapid, 'https://web.push.apple.com/abc', 'https://example.com/', 0);
  const [, unsigned, signature, k] = header.match(/^vapid t=([^.]+\.[^.]+)\.([^,]+), k=(.+)$/);
  assert.equal(k, vapid.publicKey);
  assert.equal(JSON.parse(atob(unsigned.split('.')[1])).aud, 'https://web.push.apple.com');
  const key = await crypto.subtle.importKey('raw', unb64u(k), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  assert.ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, unb64u(signature), new TextEncoder().encode(unsigned)));
});

test('only real push services are accepted', () => {
  assert.ok(validSubscription({ endpoint: 'https://web.push.apple.com/abc', keys }));
  for (const endpoint of ['http://web.push.apple.com/a', 'https://evil.com/', 'https://xpush.apple.com/', 'nope']) {
    assert.ok(!validSubscription({ endpoint, keys }));
  }
  assert.ok(!validSubscription(null));
});
