// What a file really is, from its first bytes, and the name it is given back with. No pictures are read or changed here
// (that is images.ts): these are the checks every upload goes through.
import zlib from 'node:zlib';

// Types browsers and email apps show as pictures. Other pictures (TIFF, BMP, AVIF) are kept as files to download.
export const SHOWN: Record<string, string> = { jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp' };
export const MIME: Record<string, string> = { ...SHOWN, heic: 'image/heic', avif: 'image/avif', bmp: 'image/bmp', tiff: 'image/tiff', pdf: 'application/pdf' };

// What a file really is, from its first bytes (a file's name and the browser's type can't be trusted)
export function kindOf(b: Buffer | null | undefined): string | null {
  if (!b || b.length < 12) return null;
  const s = (i: number, n: number) => b.toString('latin1', i, i + n);
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (s(0, 8) === '\x89PNG\r\n\x1a\n') return 'png';
  if (s(0, 4) === 'GIF8') return 'gif';
  if (s(0, 4) === 'RIFF' && s(8, 4) === 'WEBP') return 'webp';
  if (s(0, 5) === '%PDF-') return 'pdf';
  if (s(0, 4) === 'II*\0' || s(0, 4) === 'MM\0*') return 'tiff';
  if (s(0, 2) === 'BM' && b.readUInt32LE(2) === b.length) return 'bmp';
  if (s(4, 4) === 'ftyp') {
    // the HEIF family: the brands say HEVC (HEIC, from phone cameras) or AV1 (AVIF)
    const brands = s(8, Math.max(0, Math.min(b.readUInt32BE(0), 64) - 8));
    if (/avi[fs]/.test(brands)) return 'avif';
    if (/^(heic|heix|hevc|hevx|mif1|msf1)/.test(brands)) return 'heic';
  }
  return null;
}

// Documents a notice may carry: PDF, Word, Excel. Decided by what is inside the file, never by its name.
export const DOC_MIME: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  doc: 'application/msword',
  xls: 'application/vnd.ms-excel',
};
export const EXT: Record<string, string> = {
  jpeg: 'jpg',
  png: 'png',
  gif: 'gif',
  webp: 'webp',
  heic: 'heic',
  avif: 'avif',
  bmp: 'bmp',
  tiff: 'tiff',
  pdf: 'pdf',
  docx: 'docx',
  xlsx: 'xlsx',
  doc: 'doc',
  xls: 'xls',
};

// The files inside a zip, read from its directory at the end of the file. null when this is not a zip we can read.
interface ZipEntry {
  name: string;
  method: number;
  csize: number;
  usize: number;
  offset: number;
}
function zipEntries(b: Buffer): ZipEntry[] | null {
  let e = -1;
  for (let i = b.length - 22, min = Math.max(0, b.length - 65557); i >= min; i--)
    if (b.readUInt32LE(i) === 0x06054b50) {
      e = i;
      break;
    }
  if (e < 0) return null;
  const count = b.readUInt16LE(e + 10),
    size = b.readUInt32LE(e + 12),
    start = b.readUInt32LE(e + 16);
  if (!count || count > 5000 || start + size > b.length) return null; // empty, huge, or zip64: not what Word and Excel save
  const out: ZipEntry[] = [];
  let p = start;
  for (let i = 0; i < count; i++) {
    if (p + 46 > b.length || b.readUInt32LE(p) !== 0x02014b50) return null;
    const nlen = b.readUInt16LE(p + 28);
    out.push({
      name: b.toString('utf8', p + 46, p + 46 + nlen),
      method: b.readUInt16LE(p + 10),
      csize: b.readUInt32LE(p + 20),
      usize: b.readUInt32LE(p + 24),
      offset: b.readUInt32LE(p + 42),
    });
    p += 46 + nlen + b.readUInt16LE(p + 30) + b.readUInt16LE(p + 32);
  }
  return out;
}
// One small text file from the zip
function zipText(b: Buffer, e: ZipEntry | undefined, max = 2e6): string | null {
  if (!e || e.usize > max || e.offset + 30 > b.length || b.readUInt32LE(e.offset) !== 0x04034b50) return null;
  const at = e.offset + 30 + b.readUInt16LE(e.offset + 26) + b.readUInt16LE(e.offset + 28),
    raw = b.subarray(at, at + e.csize);
  try {
    return e.method === 0 ? raw.toString('utf8') : e.method === 8 ? zlib.inflateRawSync(raw, { maxOutputLength: max }).toString('utf8') : null;
  } catch {
    return null;
  }
}
// A plain Word (.docx) or Excel (.xlsx) file. 'macro' for macro-enabled files and templates (whatever they are named),
// macro sheets and ActiveX parts; null for any zip that merely carries a Word-looking name inside (a .jar, a zip with a program).
// Folders Word and Excel themselves add are fine: a Microsoft 365 sensitivity label (docMetadata/), a custom ribbon or
// toolbar (customUI/, userCustomization/), signatures (package/, _xmlsignatures/) and an editor's left-overs ([trash]/).
const OFFICE_MAIN: Record<string, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml',
};
function officeKind(b: Buffer): string | null {
  const es = zipEntries(b);
  if (!es) return null;
  const types = zipText(
    b,
    es.find(e => e.name === '[Content_Types].xml'),
  );
  if (!types) return null;
  if (/macroenabled|vbaproject|macrosheet|activex/i.test(types) || es.some(e => /vbaproject|vbadata|macrosheet|activex/i.test(e.name))) return 'macro'; // .docm, .xlsm, macro templates
  const kind = Object.keys(OFFICE_MAIN).find(k => types.includes(OFFICE_MAIN[k]));
  if (!kind) return null; // other templates and everything else stop here
  const home = kind === 'docx' ? 'word/' : 'xl/';
  const fine = (n: string) =>
    n === '[Content_Types].xml' ||
    /^(_rels|docProps|customXml|_xmlsignatures|docMetadata|customUI|userCustomization|package|\[trash\])\//.test(n) ||
    n.startsWith(home);
  if (!es.some(e => e.name.startsWith(home)) || es.some(e => !fine(e.name) || /\.(exe|dll|com|scr|msi|bat|cmd|ps1|vbs|js|jse|wsf|hta|jar|lnk)$/i.test(e.name)))
    return null;
  return kind;
}
// Old Word / Excel (.doc, .xls): which one from the streams inside; 'macro' for a file with a VBA project
function oleKind(b: Buffer): string | null {
  const has = (t: string) => b.includes(Buffer.from(t, 'utf16le'));
  if (has('_VBA_PROJECT')) return has('WordDocument') || has('Workbook') || has('Book') ? 'macro' : null;
  return has('WordDocument') ? 'doc' : has('Workbook') || has('Book') ? 'xls' : null;
}
// What a notice's file is: a picture kind, 'pdf', 'docx', 'xlsx', 'doc', 'xls'; 'macro' for a Word or Excel file that
// carries macros (never stored); null for anything else.
export function docKindOf(b: Buffer | null | undefined): string | null {
  const k = kindOf(b);
  if (k) return k;
  if (!b || b.length < 8) return null;
  if (b.readUInt32BE(0) === 0x504b0304) return officeKind(b);
  if (b.readUInt32BE(0) === 0xd0cf11e0 && b.readUInt32BE(4) === 0xa1b11ae1) return oleKind(b);
  return null;
}
// The name a stored file is given back with: its own name, ending in the type it really is (so "tools.zip" can't be a
// name for a Word file, and a long name keeps its ending)
export function safeName(name: unknown, kind: string, max = 120) {
  const ext = EXT[kind] || 'bin',
    base =
      String(name || '')
        .replace(/[\u0000-\u001f\\/]+/g, ' ')
        .trim()
        .replace(/\.[A-Za-z0-9]{1,5}$/, '')
        .trim() || 'file';
  return `${base.slice(0, max - ext.length - 1)}.${ext}`;
}
