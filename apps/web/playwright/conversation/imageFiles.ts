/**
 * Invented files for the image scenarios (Spec 2337): real PNGs, drawn here, so a browser decodes them and
 * a thumbnail can be seen to show its picture; and the files the box or Tower refuses. Each picture has a
 * length of its own, which tells one upload from another.
 */

import { crc32, deflateSync } from 'node:zlib';
import { PASTE_IMAGE_MAX_BYTES } from '@cluesmith/codev-types';
import type { InputFile } from './driver.js';

type Colour = readonly [red: number, green: number, blue: number];

const WHITE: Colour = [255, 255, 255];
const RED: Colour = [204, 41, 41];
const BLUE: Colour = [36, 84, 196];
const GREEN: Colour = [34, 139, 87];
const AMBER: Colour = [222, 154, 24];

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const check = Buffer.alloc(4);
  check.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, check]);
}

/** A PNG of `width` × `height`, each pixel as `paint` says. */
function png(name: string, width: number, height: number, paint: (x: number, y: number) => Colour): InputFile {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  // 8 bits a channel, red, green and blue.
  header[8] = 8;
  header[9] = 2;
  const rows = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) rows.set(paint(x, y), y * (1 + width * 3) + 1 + x * 3);
  }
  return {
    name,
    mimeType: 'image/png',
    buffer: Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', header),
      chunk('IDAT', deflateSync(rows)),
      chunk('IEND', Buffer.alloc(0)),
    ]),
  };
}

/** Wider than tall: its long side is what a thumbnail's limit is about. */
export const SQUARE = png('red-square.png', 320, 200, (x, y) => (x >= 110 && x < 210 && y >= 50 && y < 150 ? RED : WHITE));

/** Taller than wide. */
export const TRIANGLE = png('blue-triangle.png', 180, 300, (x, y) => (y >= 60 && y < 240 && Math.abs(x - 90) * 2 < (y - 60) * 0.8 ? BLUE : WHITE));

export const CIRCLE = png('green-circle.png', 240, 240, (x, y) => (Math.hypot(x - 120, y - 120) < 80 ? GREEN : WHITE));

export const STRIPES = png('amber-stripes.png', 300, 160, (x, y) => ((x + y) % 60 < 30 ? AMBER : WHITE));

/** One too many, after the four above. */
export const FIFTH = png('fifth.png', 40, 40, () => BLUE);

/**
 * A picture just under the upload limit, as the measurement's (9.7 MB of noise, which a PNG cannot make
 * smaller): Claude Code takes seconds to attach it. Drawn when asked for: it takes a moment.
 */
export function largePicture(): InputFile {
  let seed = 1;
  const next = (): number => {
    seed = (seed * 48_271) % 2_147_483_647;
    return (seed >>> 8) & 0xff;
  };
  return png('noise.png', 1_800, 1_800, () => [next(), next(), next()]);
}

/** A picture over the upload limit: refused by the page before any upload. */
export const TOO_LARGE: InputFile = {
  name: 'huge.png',
  mimeType: 'image/png',
  buffer: Buffer.concat([SQUARE.buffer, Buffer.alloc(PASTE_IMAGE_MAX_BYTES + 1 - SQUARE.buffer.length)]),
};

/** A text file (Issue #2460): a document, taken by its name, shown by name and size. */
export const NOTES: InputFile = { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Some invented notes.\n') };

/** A PDF (Issue #2460), invented: its first bytes are what Tower reads. */
export const PAPER: InputFile = {
  name: 'paper.pdf',
  mimeType: 'application/pdf',
  buffer: Buffer.from('%PDF-1.7\n% An invented paper.\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n', 'latin1'),
};

/** A Word file (Issue #2460): not on the list, refused in place, saying office files are not taken. */
export const LETTER: InputFile = {
  name: 'letter.docx',
  mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  buffer: Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('an invented letter')]),
};

/** A type Claude Code does not take. */
export const HEIC: InputFile = { name: 'photo.heic', mimeType: 'image/heic', buffer: Buffer.from('an invented photo') };

/** Not an image, and says it is one: only its bytes tell, and Tower reads them. */
export const LYING: InputFile = { name: 'claims-to-be.png', mimeType: 'image/png', buffer: Buffer.from('These bytes are words, not a picture.\n') };
