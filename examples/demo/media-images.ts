// Real PNG images made in memory, so the demo and the e2e specs need no binary fixtures: the seeded gallery images and
// the files the specs upload. A PNG of any size, painted per pixel; `padTo` adds bytes after IEND (decoders ignore
// them) to make a large upload cheaply.
import { crc32, deflateSync } from "node:zlib";

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

export type Paint = (x: number, y: number) => [number, number, number];

/** A width × height RGB PNG painted by `paint`, optionally padded with zero bytes to `padTo` bytes in all. */
export function makePng(width: number, height: number, paint: Paint, padTo = 0): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // RGB
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    for (let x = 0; x < width; x++) rows.set(paint(x, y), row + 1 + x * 3);
  }
  const png = Buffer.concat([
    SIGNATURE,
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  return padTo > png.length ? Buffer.concat([png, Buffer.alloc(padTo - png.length)]) : png;
}

const mix = (a: number, b: number, t: number) => Math.round(a + (b - a) * t);

/** A warm diagonal gradient with a loaf-ish ellipse: the seeded hero. */
export const loaf: Paint = (x, y) => {
  const t = (x + y) / 500;
  const inLoaf = ((x - 160) / 110) ** 2 + ((y - 100) / 55) ** 2 < 1;
  return inLoaf ? [196, 130, 63] : [mix(233, 201, t), mix(220, 162, t), mix(198, 122, t)];
};

/** A cool gradient with three buns: the seeded card, and the specs' uploads. */
export const buns: Paint = (x, y) => {
  const t = (x + y) / 400;
  const bun = [60, 120, 180].some((cx) => ((x - cx) / 32) ** 2 + ((y - 70) / 28) ** 2 < 1);
  return bun ? [201, 139, 74] : [mix(223, 159, t), mix(232, 180, t), mix(239, 196, t)];
};
