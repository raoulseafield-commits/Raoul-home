// Reads the two barcodes the gate scans:
//  - the vehicle licence disc (plain text, fields separated by %)
//  - the South African driving licence card (720 bytes, RSA-wrapped)
// Nothing here talks to the network; the card is decoded on the guard's phone.

export type Disc = { plate: string; description: string; expiry: string | null };
export type Licence = { name: string; idNumber: string; licenceNumber: string };

/**
 * Licence disc: %MVL1CC%0155%4024T0KY%1%4024048NGC8X%CA123456%DFG123L%Hatch back%VOLKSWAGEN%POLO%White / Wit%VIN%ENGINE%2026-08-31%
 * Field 6 is the number plate, 9 to 11 make, model and colour, 14 the expiry date.
 */
export function parseDisc(text: string): Disc | null {
  const f = text.trim().split("%");
  if (f.length < 13 || !/^MVL/i.test(f[1] ?? "")) return null;
  const plate = (f[6] ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (plate.length < 2 || plate.length > 12) return null;
  const first = (s: string | undefined) => (s ?? "").split("/")[0].trim();
  const description = [first(f[11]), first(f[9]), first(f[10])].filter(Boolean).join(" ").slice(0, 80);
  const expiry = /^\d{4}-\d{2}-\d{2}$/.test(f[14] ?? "") ? f[14] : null;
  return { plate, description, expiry };
}

// Public keys printed in every open-source reader of these cards. They only
// unwrap what the card issuer wrapped; they cannot create a card.
type KeySet = { k128: string; k74: string };
const KEYS: Record<string, KeySet> = {
  "01e10245": {
    k128: "MIGXAoGBAP7S4cJ+M2MxbncxenpSxUmBOVGGvkl0dgxyUY1j4FRKSNCIszLFsMNwx2XWXZg8H53gpCsxDMwHrncL0rYdak3M6sdXaJvcv2CEePrzEvYIfMSWw3Ys9cRlHK7No0mfrn7bfrQOPhjrMEFw6R7VsVaqzm9DLW7KbMNYUd6MZ49nAhEAu3l//ex/nkLJ1vebE3BZ2w==",
    k74: "MGACSwD/POxrX0Djw2YUUbn8+u866wbcIynA5vTczJJ5cmcWzhW74F7tLFcRvPj1tsj3J221xDv6owQNwBqxS5xNFvccDOXqlT8MdUxrFwIRANsFuoItmswz+rfY9Cf5zmU=",
  },
  "019b0945": {
    k128: "MIGWAoGBAMqfGO9sPz+kxaRh/qVKsZQGul7NdG1gonSS3KPXTjtcHTFfexA4MkGAmwKeu9XeTRFgMMxX99WmyaFvNzuxSlCFI/foCkx0TZCFZjpKFHLXryxWrkG1Bl9++gKTvTJ4rWk1RvnxYhm3n/Rxo2NoJM/822Oo7YBZ5rmk8NuJU4HLAhAYcJLaZFTOsYU+aRX4RmoF",
    k74: "MF8CSwC0BKDfEdHKz/GhoEjU1XP5U6YsWD10klknVhpteh4rFAQlJq9wtVBUc5DqbsdI0w/bga20kODDahmGtASy9fae9dobZj5ZUJEw5wIQMJz+2XGf4qXiDJu0R2U4Kw==",
  },
};

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const toBig = (b: Uint8Array) => (b.length ? BigInt("0x" + hex(b)) : 0n);

/** A DER "SEQUENCE { modulus, exponent }" as two big numbers. */
function readKey(base64: string): { n: bigint; e: bigint } {
  const der = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  let i = 0;
  const length = () => {
    let len = der[i++];
    if (len & 0x80) {
      let count = len & 0x7f;
      len = 0;
      while (count--) len = (len << 8) | der[i++];
    }
    return len;
  };
  const integer = () => {
    i++; // tag
    const len = length();
    const value = toBig(der.subarray(i, i + len));
    i += len;
    return value;
  };
  i++; // sequence tag
  length();
  return { n: integer(), e: integer() };
}

function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  let result = 1n;
  base %= mod;
  while (exp > 0n) {
    if (exp & 1n) result = (result * base) % mod;
    base = (base * base) % mod;
    exp >>= 1n;
  }
  return result;
}

function unwrap(block: Uint8Array, key: { n: bigint; e: bigint }): number[] {
  // Keep leading zero bytes so every block stays its full length.
  const h = modPow(toBig(block), key.e, key.n).toString(16).padStart(block.length * 2, "0");
  const out: number[] = [];
  for (let i = 0; i < h.length; i += 2) out.push(parseInt(h.slice(i, i + 2), 16));
  return out;
}

/** Driving licence card barcode to the holder's name, ID number and licence number. */
export function parseLicence(bytes: Uint8Array, keys: Record<string, KeySet> = KEYS): Licence | null {
  if (bytes.length < 720) return null;
  const set = keys[hex(bytes.subarray(0, 4))];
  if (!set) return null;
  const k128 = readKey(set.k128);
  const k74 = readKey(set.k74);
  const data: number[] = [];
  for (let b = 0; b < 5; b++) data.push(...unwrap(bytes.subarray(6 + b * 128, 134 + b * 128), k128));
  data.push(...unwrap(bytes.subarray(646, 720), k74));
  return readFields(data);
}

/**
 * The text section starts after the 0x82 marker. Fields end with 0xe0;
 * 0xe1 ends a field and says the next one is empty. Order: four vehicle
 * codes, surname, initials, PrDP code, two country codes, four restrictions,
 * licence number, then the ID number.
 */
export function readFields(data: number[]): Licence | null {
  const marker = data.indexOf(0x82);
  if (marker < 0) return null;
  let i = marker + (data[marker + 1] === 0x5a ? 2 : 1);
  const values: string[] = [];
  let previous = 0;
  while (values.length < 14) {
    let end = i;
    while (end < data.length && data[end] !== 0xe0 && data[end] !== 0xe1) end++;
    if (end >= data.length) return null;
    const value = String.fromCharCode(...data.slice(i, end));
    if (previous === 0xe1) {
      values.push("");
      if (value) values.push(value);
    } else values.push(value);
    previous = data[end];
    i = end + 1;
  }
  const printable = (s: string) => s.replace(/[^\x20-\x7e]/g, "").trim();
  const idNumber = printable(String.fromCharCode(...data.slice(i, i + 13)));
  const licenceNumber = printable(values[13]);
  const name = [printable(values[5]), printable(values[4])].filter(Boolean).join(" ");
  if (!/^[0-9A-Z]{6,13}$/i.test(idNumber) || !/^[0-9A-Z]{6,16}$/i.test(licenceNumber) || !name) return null;
  return { name: name.slice(0, 80), idNumber, licenceNumber };
}

/** A resident's pass or a worker's gate card (a QR code made by this app). */
export function parsePass(text: string): string | null {
  return /^JP[RW]\.[0-9a-f]{64}$/.test(text.trim()) ? text.trim() : null;
}

// ---------------------------------------------------------------- camera reading

export type Barcode = { text: string; bytes: Uint8Array };
type Reader = (input: ImageData | Blob, attempt?: number) => Promise<Barcode[]>;
let reader: Promise<Reader> | null = null;

/** Loads the barcode reader the first time a scan is started. */
export function loadReader(): Promise<Reader> {
  reader ??= (async () => {
    const [zxing, wasm] = await Promise.all([
      import("zxing-wasm/reader"),
      import("zxing-wasm/reader/zxing_reader.wasm?url"),
    ]);
    zxing.prepareZXingModule({
      overrides: { locateFile: (path: string, prefix: string) => (path.endsWith(".wasm") ? wasm.default : prefix + path) },
    });
    return async (input, attempt = 0) => {
      // Alternate between two ways of separating black from white: one copes
      // with shadows, the other with glare on a laminated card.
      const found = await zxing.readBarcodes(input, {
        formats: ["PDF417", "QRCode"], tryHarder: true, tryRotate: true, tryInvert: false, maxNumberOfSymbols: 1,
        binarizer: attempt % 2 ? "GlobalHistogram" : "LocalAverage",
      });
      return found.filter((r) => r.isValid).map((r) => ({ text: r.text, bytes: r.bytes }));
    };
  })();
  reader.catch(() => { reader = null; });
  return reader;
}
