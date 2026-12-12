// Checks the licence disc and driver's licence readers.
//   node --experimental-strip-types tests/scan.test.mjs
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { parseDisc, parseLicence, readFields } from "../src/scan.ts";
import { pdf417Png, readPdf417, SAMPLE_DISC } from "./barcode.mjs";

let passed = 0;
async function check(name, fn) {
  try { await fn(); passed++; console.log("  ok  " + name); }
  catch (e) { console.log("FAIL  " + name + "\n      " + e.message); process.exitCode = 1; }
}

console.log("\nLicence disc");
await check("reads plate, vehicle and expiry from the disc text", () => {
  assert.deepEqual(parseDisc(SAMPLE_DISC), { plate: "CA123456", description: "White VOLKSWAGEN POLO", expiry: "2027-08-31" });
});
await check("rejects other barcodes", () => {
  assert.equal(parseDisc("https://example.org/"), null);
  assert.equal(parseDisc("%ABC%1%2%3%4%5%CA1%7%8%9%10%11%12%13%"), null);
  assert.equal(parseDisc(""), null);
});
await check("reads the disc from a barcode image", async () => {
  const [code] = await readPdf417(await pdf417Png(SAMPLE_DISC));
  assert.equal(parseDisc(code.text).plate, "CA123456");
});

console.log("\nDriver's licence");
// A stand-in card: same layout as a real one, wrapped with keys made here
// (the real issuer's private keys are not public, so a real card cannot be forged for a test).
const text = (s) => [...Buffer.from(s, "latin1")];
const fields = [
  0x01, 0xe1, 0x02, 0x45, 0x00, 0x40, 0x00, 0x20, 0x82, 0x5a,
  ...text("B"), 0xe1, 0xe1, 0xe1,          // vehicle codes: B and three empty
  ...text("MOKOENA"), 0xe0, ...text("T J"), 0xe1, // surname, initials, no PrDP code
  ...text("ZA"), 0xe0, ...text("ZA"), 0xe0,
  ...text("0"), 0xe0, ...text("0"), 0xe0, ...text("0"), 0xe0, ...text("0"), 0xe0,
  ...text("600500012ABC"), 0xe0,
  ...text("9001015009087"),
  0x02, 0x20, 0x10, 0x01, 0x15, 0xaa, 0xa0, 0x57,
];
await check("reads name, ID number and licence number from the unwrapped fields", () => {
  assert.deepEqual(readFields(fields), { name: "T J MOKOENA", idNumber: "9001015009087", licenceNumber: "600500012ABC" });
});
await check("rejects data that is not a licence", () => {
  assert.equal(readFields([1, 2, 3]), null);
  assert.equal(readFields([0x82, 0x5a, ...text("no delimiters here")]), null);
});

const big = (b) => BigInt("0x" + Buffer.from(b).toString("hex"));
const pow = (b, e, m) => { let r = 1n; b %= m; while (e > 0n) { if (e & 1n) r = (r * b) % m; b = (b * b) % m; e >>= 1n; } return r; };
function testKey(bits) {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: bits });
  const jwk = privateKey.export({ format: "jwk" });
  return {
    der: publicKey.export({ type: "pkcs1", format: "der" }).toString("base64"),
    n: big(Buffer.from(jwk.n, "base64url")), d: big(Buffer.from(jwk.d, "base64url")),
  };
}
const k128 = testKey(1024), k74 = testKey(592);
function wrap(plain, key, size) {
  return [...Buffer.from(pow(big(plain), key.d, key.n).toString(16).padStart(size * 2, "0"), "hex")];
}
const header = [0x01, 0x9b, 0x09, 0x45, 0x00, 0x00];
const filler = (n) => Array.from({ length: n }, (_, i) => (i * 7 + 3) % 200 + 1);
const card = Uint8Array.from([
  ...header, ...wrap(fields, k128, 128),
  ...wrap(filler(100), k128, 128), ...wrap(filler(100), k128, 128), ...wrap(filler(100), k128, 128), ...wrap(filler(100), k128, 128),
  ...wrap(filler(60), k74, 74),
]);
const keys = { "019b0945": { k128: k128.der, k74: k74.der } };

await check("unwraps a 720-byte card and reads the holder", () => {
  assert.equal(card.length, 720);
  assert.deepEqual(parseLicence(card, keys), { name: "T J MOKOENA", idNumber: "9001015009087", licenceNumber: "600500012ABC" });
});
await check("rejects short data, unknown card versions and cards wrapped with other keys", () => {
  assert.equal(parseLicence(card.subarray(0, 500), keys), null);
  assert.equal(parseLicence(Uint8Array.from([9, 9, 9, 9, ...card.subarray(4)]), keys), null);
  assert.equal(parseLicence(card), null); // test card against the real issuer keys
});
await check("the card's raw bytes survive a barcode image round trip", async () => {
  const [code] = await readPdf417(await pdf417Png(card));
  assert.deepEqual([...code.bytes], [...card]);
  assert.equal(parseLicence(code.bytes, keys).idNumber, "9001015009087");
});

console.log(`\n${passed} checks passed${process.exitCode ? ", some FAILED" : ""}`);
