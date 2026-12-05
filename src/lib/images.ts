// Photos are kept in formats every browser and email app can show. The app shrinks photos to JPEG on the phone before
// upload; what the phone's browser can't open (HEIC from iPhones and many Android cameras, in Chrome) arrives as it is
// and is turned into JPEG here.
import decodeHeic from 'heic-decode';
import jpeg from 'jpeg-js';
import { Worker } from 'node:worker_threads';

export { SHOWN, MIME, kindOf, DOC_MIME, EXT, docKindOf, safeName } from './file-kinds.ts';

// A JPEG without what the camera hides in it: the place it was taken (GPS), the phone's make and model, the date, a
// small copy of the uncropped photo, editing history, and anything stuck on after the picture (the video clip of a
// "motion photo"). The picture itself is copied byte for byte: nothing is decoded or compressed again. Which way up
// the photo is shown (its orientation) and its colour profile are kept. A file this cannot read comes back unchanged.
export function jpegClean(b) {
  try {
    if (!Buffer.isBuffer(b) || b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return b;
    const head: any[] = [],
      icc = s => s[1] === 0xe2 && s.length >= 16 && s.toString('latin1', 4, 16) === 'ICC_PROFILE\0';
    let p = 2,
      turn = 0,
      dropped = false;
    for (;;) {
      // the segments before the picture data
      while (p < b.length - 1 && b[p] === 0xff && b[p + 1] === 0xff) p++; // fill bytes
      if (p + 4 > b.length || b[p] !== 0xff) return b;
      const m = b[p + 1];
      if (m === 0xda) break; // start of scan: the picture follows
      if (m === 0xd8 || m === 0xd9 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) return b; // not where these belong: leave the file alone
      const len = b.readUInt16BE(p + 2);
      if (len < 2 || p + 2 + len > b.length) return b;
      const seg = b.subarray(p, p + 2 + len);
      p += 2 + len;
      if (m === 0xe1 && seg.length >= 12 && seg.toString('latin1', 4, 10) === 'Exif\0\0') turn = turn || exifTurn(seg.subarray(10));
      // kept: JFIF (APP0), the colour profile (APP2 ICC), Adobe's colour marker (APP14) and everything the decoder needs.
      // Dropped: Exif and XMP (APP1), other APP segments (maker notes, multi-picture index, Photoshop/IPTC) and comments.
      if ((m >= 0xe1 && m <= 0xef && m !== 0xee && !icc(seg)) || m === 0xfe) dropped = true;
      else head.push(seg);
    }
    // the picture data, scan after scan, up to the end marker; inside it FF is always followed by 00 or a restart marker
    let q = p,
      end = -1;
    while (q < b.length - 1) {
      if (b[q] !== 0xff) {
        q++;
        continue;
      }
      const m = b[q + 1];
      if (m === 0x00 || m === 0xff || (m >= 0xd0 && m <= 0xd7)) {
        q += m === 0xff ? 1 : 2;
        continue;
      }
      if (m === 0xd9) {
        end = q + 2;
        break;
      }
      if (q + 4 > b.length) break;
      const len = b.readUInt16BE(q + 2);
      if (len < 2 || q + 2 + len > b.length) break;
      q += 2 + len; // a table or the header of the next scan
    }
    if (end < 0) end = b.length; // no end marker found: keep everything after the header as it is
    if (!dropped && end === b.length) return b;
    const out = [b.subarray(0, 2)];
    const jfif = head.length && head[0][1] === 0xe0 ? head.shift() : null;
    if (jfif) out.push(jfif);
    if (turn > 1 && turn <= 8)
      out.push(
        Buffer.from([
          0xff,
          0xe1,
          0x00,
          0x22,
          0x45,
          0x78,
          0x69,
          0x66,
          0x00,
          0x00,
          0x4d,
          0x4d,
          0x00,
          0x2a,
          0x00,
          0x00,
          0x00,
          0x08,
          0x00,
          0x01,
          0x01,
          0x12,
          0x00,
          0x03,
          0x00,
          0x00,
          0x00,
          0x01,
          0x00,
          turn,
          0x00,
          0x00,
          0x00,
          0x00,
          0x00,
          0x00,
        ]),
      ); // an Exif block that holds the orientation and nothing else
    return Buffer.concat([...out, ...head, b.subarray(p, end)]);
  } catch {
    return b;
  }
}
// the orientation (1 to 8) from an Exif block, 0 when it has none
function exifTurn(t) {
  if (t.length < 14) return 0;
  const le = t.toString('latin1', 0, 2) === 'II';
  if (!le && t.toString('latin1', 0, 2) !== 'MM') return 0;
  const u16 = o => (le ? t.readUInt16LE(o) : t.readUInt16BE(o)),
    u32 = o => (le ? t.readUInt32LE(o) : t.readUInt32BE(o));
  if (u16(2) !== 42) return 0;
  const ifd = u32(4);
  if (ifd + 2 > t.length) return 0;
  for (let i = 0, n = u16(ifd); i < n && ifd + 2 + (i + 1) * 12 <= t.length; i++) {
    const e = ifd + 2 + i * 12;
    if (u16(e) === 0x0112) {
      const v = u16(e + 8);
      return v >= 1 && v <= 8 ? v : 0;
    }
  }
  return 0;
}

// HEIC → JPEG, at most `max` pixels on the long side (phone photos are 3000–8000 px; 1920 shows the problem clearly)
// A HEIC file says how big its picture is, and decoding takes width × height × 4 bytes of memory whatever the file's own size:
// a small file can claim a huge picture. The claim is read first and anything past maxPixels (no phone camera comes near
// 50 megapixels at full size… the largest today are 48–50) is refused before a byte of it is decoded.
export const HEIC_MAX_PIXELS = 60e6;
// Decoding a big HEIC takes seconds of CPU and hundreds of MB: on the server's own thread that would stop every other
// request meanwhile. So the server converts in a worker thread (heic-worker.js), one picture at a time, with a time limit;
// a picture that hangs or crashes only ends its own worker. A short queue waits; past that the upload is told to try again.
const HEIC_TIMEOUT_MS = Number(process.env.HEIC_TIMEOUT_MS) || 45000,
  HEIC_QUEUE_MAX = 8;
let heicTurn = Promise.resolve(),
  heicWaiting = 0;
export async function heicToJpeg(buf, max = 1920, maxPixels = HEIC_MAX_PIXELS): Promise<any> {
  if (heicWaiting >= HEIC_QUEUE_MAX) throw new Error('too many photos are being converted right now: try again in a minute');
  heicWaiting++;
  const mine = heicTurn.then(() => heicInWorker(buf, max, maxPixels));
  heicTurn = mine.then(
    () => {},
    () => {},
  );
  try {
    return await mine;
  } finally {
    heicWaiting--;
  }
}
function heicInWorker(buf, max, maxPixels) {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('./heic-worker.ts', import.meta.url), { workerData: { buf, max, maxPixels } });
    let done = false;
    const end = (err, jpg?) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      w.terminate().catch(() => {});
      if (err) reject(err);
      else resolve(jpg);
    };
    const timer = setTimeout(() => end(new Error('the photo took too long to convert')), HEIC_TIMEOUT_MS);
    w.on('message', m => (m.error ? end(new Error(m.error)) : end(null, Buffer.from(m.jpg))));
    w.on('error', (e: Error) => end(new Error(`could not convert the photo (${e.message})`)));
    w.on('exit', () => end(new Error('could not convert the photo')));
  });
}
// the conversion itself: run by heic-worker.js, never on the server's own thread
export async function heicToJpegHere(buf, max = 1920, maxPixels = HEIC_MAX_PIXELS) {
  const pictures = await decodeHeic.all({ buffer: buf });
  let width, height, data;
  try {
    const first = pictures[0];
    if (!first || !(first.width > 0 && first.height > 0)) throw new Error('not a readable HEIC picture');
    if (first.width * first.height > maxPixels) throw new Error(`picture too large to convert (${first.width}×${first.height})`);
    ({ width, height, data } = await first.decode());
  } finally {
    pictures.dispose();
  }
  const k = Math.min(1, max / Math.max(width, height)),
    W = Math.max(1, Math.round(width * k)),
    H = Math.max(1, Math.round(height * k));
  return Buffer.from(jpeg.encode({ data: k < 1 ? shrink(data, width, height, W, H) : data, width: W, height: H }, 85).data);
}

// Smaller RGBA picture: each new pixel is the average of the pixels it covers
function shrink(src, w, h, W, H) {
  const out = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    const y0 = Math.floor((y * h) / H),
      y1 = Math.max(y0 + 1, Math.floor(((y + 1) * h) / H));
    for (let x = 0; x < W; x++) {
      const x0 = Math.floor((x * w) / W),
        x1 = Math.max(x0 + 1, Math.floor(((x + 1) * w) / W));
      let r = 0,
        g = 0,
        bl = 0,
        n = 0;
      for (let yy = y0; yy < y1; yy++)
        for (let i = (yy * w + x0) * 4, e = (yy * w + x1) * 4; i < e; i += 4) {
          r += src[i];
          g += src[i + 1];
          bl += src[i + 2];
          n++;
        }
      const o = (y * W + x) * 4;
      out[o] = r / n;
      out[o + 1] = g / n;
      out[o + 2] = bl / n;
      out[o + 3] = 255;
    }
  }
  return out;
}
