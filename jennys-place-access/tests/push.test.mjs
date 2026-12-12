// Checks that a push message we encrypt can be read back by an independent
// implementation of the standard, and that the sender identity verifies.
//   node --experimental-strip-types tests/push.test.mjs
import assert from "node:assert/strict";
import crypto from "node:crypto";
import ece from "http_ece";
import { encrypt, vapidHeader, b64url, fromB64url } from "../supabase/functions/_shared/webpush.ts";

let passed = 0;
const check = async (name, fn) => { await fn(); passed++; console.log("  ok  " + name); };

console.log("\nPush notifications");
await check("a message encrypted for a phone decrypts on that phone only", async () => {
  const phone = crypto.createECDH("prime256v1"); phone.generateKeys();
  const auth = crypto.randomBytes(16);
  const sub = { p256dh: b64url(phone.getPublicKey()), auth: b64url(auth) };
  const text = JSON.stringify({ title: "Visitor at the gate", body: "Thabo Mokoena is waiting." });
  const sealed = Buffer.from(await encrypt(sub, text));
  assert.equal(ece.decrypt(sealed, { version: "aes128gcm", privateKey: phone, authSecret: auth }).toString(), text);
  const other = crypto.createECDH("prime256v1"); other.generateKeys();
  assert.throws(() => ece.decrypt(sealed, { version: "aes128gcm", privateKey: other, authSecret: auth }));
  assert.notDeepEqual(Buffer.from(await encrypt(sub, text)), sealed); // fresh key and salt each time
});
await check("the sender identity is signed for the push service and expires", async () => {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const publicKey = b64url(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
  const privateJwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const header = await vapidHeader("https://fcm.googleapis.com/fcm/send/abc", { publicKey, privateJwk, subject: "https://example.org" }, 1_700_000_000_000);
  const [, token, key] = header.match(/^vapid t=([^,]+), k=(.+)$/);
  assert.equal(key, publicKey);
  const [h, c, s] = token.split(".");
  const claims = JSON.parse(Buffer.from(fromB64url(c)).toString());
  assert.equal(claims.aud, "https://fcm.googleapis.com");
  assert.equal(claims.exp, 1_700_000_000 + 12 * 3600);
  assert.ok(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, pair.publicKey, fromB64url(s), new TextEncoder().encode(h + "." + c)));
});
console.log(`\n${passed} checks passed`);
