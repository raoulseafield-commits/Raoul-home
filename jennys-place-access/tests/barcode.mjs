// Makes and reads PDF417 barcodes in Node for the tests (same engine the app uses).
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { prepareZXingModule, readBarcodes, writeBarcode } from "zxing-wasm/full";

const wasm = createRequire(import.meta.url).resolve("zxing-wasm/full/zxing_full.wasm");
prepareZXingModule({ overrides: { wasmBinary: readFileSync(wasm) } });

/** PNG bytes of a PDF417 barcode holding text or raw bytes. */
export async function pdf417Png(content) {
  const made = await writeBarcode(content, { format: "PDF417", scale: 3, addQuietZones: true });
  if (!made.image) throw new Error(made.error || "could not draw the barcode");
  return new Uint8Array(await made.image.arrayBuffer());
}

export async function readPdf417(png) {
  const found = await readBarcodes(new Blob([png], { type: "image/png" }), { formats: ["PDF417"], tryHarder: true });
  return found.filter((r) => r.isValid).map((r) => ({ text: r.text, bytes: r.bytes }));
}

export const SAMPLE_DISC =
  "%MVL1CC%0155%4024T0KY%1%4024048NGC8X%CA123456%DFG123L%Hatch back / Luikrug%VOLKSWAGEN%POLO%White / Wit%AAVZZZ6SZBU012345%CLS123456%2027-08-31%";
