#!/usr/bin/env node
// ONE Desk canteen print helper. Runs on one computer in the kitchen, on the same network as the kitchen printers.
// It asks the desk for the campus's kitchen print jobs (a KOT slip per section, test prints), sends each one to its
// printer's IP address (ESC/POS over TCP, the way network thermal printers take raw prints, usually port 9100), and
// tells the desk whether it printed. The desk is in the cloud and cannot reach the printers itself: this is the bridge.
//
//   DESK_URL=https://stmarys-desk.supercxo.ai PRINT_KEY=<key from Canteen → Set up → Printers> node tools/print-agent.mjs
//
// Needs only Node (18 or newer). Leave it running during service; Ctrl+C stops it. Optional: POLL_MS (default 3000).
import net from 'node:net';
import { pathToFileURL } from 'node:url';

const ESC = 0x1b,
  GS = 0x1d;
// text the printer can show: plain letters (₹ as Rs, other symbols dropped); its default code page is Latin
const plain = s =>
  String(s ?? '')
    .replace(/₹/g, 'Rs ')
    .replace(/[·•–—]/g, '-')
    .replace(/[×]/g, 'x')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\x20-\x7e]/g, '');
const wrap = (s, w) => {
  const out = [];
  let line = '';
  for (const word of s.split(/\s+/).filter(Boolean)) {
    if (word.length > w) {
      if (line) out.push(line);
      for (let i = 0; i < word.length; i += w) out.push(word.slice(i, i + w));
      line = '';
      continue;
    }
    if ((line ? line.length + 1 : 0) + word.length > w) {
      out.push(line);
      line = word;
    } else line = line ? line + ' ' + word : word;
  }
  if (line || !out.length) out.push(line);
  return out;
};

// lines: [{ t: text, big?: bool, bold?: bool, center?: bool } | { hr: true }]; paper '58' (32 columns) or '80' (48)
export function escpos(lines, paper = '80', reprint = false) {
  const cols = paper === '58' ? 32 : 48,
    parts = [Buffer.from([ESC, 0x40])],
    b = (...x) => parts.push(Buffer.from(x)),
    txt = s => parts.push(Buffer.from(s + '\n', 'latin1'));
  if (reprint) {
    b(ESC, 0x61, 1, ESC, 0x45, 1);
    txt('*** REPRINT ***');
    b(ESC, 0x45, 0, ESC, 0x61, 0);
  }
  for (const l of lines || []) {
    if (l.hr) {
      txt('-'.repeat(cols));
      continue;
    }
    b(ESC, 0x61, l.center ? 1 : 0, ESC, 0x45, l.bold || l.big ? 1 : 0, GS, 0x21, l.big ? 0x11 : 0x00);
    for (const w of wrap(plain(l.t), l.big ? Math.floor(cols / 2) : cols)) txt(w);
  }
  b(ESC, 0x61, 0, ESC, 0x45, 0, GS, 0x21, 0x00);
  txt('');
  txt('');
  txt('');
  b(GS, 0x56, 0x42, 0x00); // feed and cut
  return Buffer.concat(parts);
}

// one print = one TCP connection to the printer; the printer closes nothing, so we end it once written
export const send = (ip, port, data, ms = 5000) =>
  new Promise((resolve, reject) => {
    const s = net.connect({ host: ip, port: Number(port) || 9100 });
    let done = false;
    const end = e => {
      if (done) return;
      done = true;
      s.destroy();
      e ? reject(e) : resolve();
    };
    s.setTimeout(ms, () => end(new Error(`no answer from ${ip}:${port} in ${ms / 1000} s`)));
    s.on('error', e => end(new Error(e.code === 'ECONNREFUSED' ? `printer ${ip}:${port} refused the connection (off, or wrong IP/port?)` : e.message)));
    s.on('connect', () => s.end(data, () => setTimeout(() => end(), 50)));
  });

async function main() {
  const desk = String(process.env.DESK_URL || '').replace(/\/+$/, ''),
    key = process.env.PRINT_KEY || '',
    every = Math.max(100, Number(process.env.POLL_MS) || 3000);
  if (!/^https?:\/\//.test(desk) || !key) {
    console.error('Set DESK_URL (the desk address) and PRINT_KEY (Canteen → Set up → Printers → Create key).');
    process.exit(1);
  }
  const call = async (p, body) => {
    const r = await fetch(desk + '/api/canteen-print' + p, {
      method: body ? 'POST' : 'GET',
      headers: { 'x-print-key': key, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (r.status === 401) throw Object.assign(new Error('The desk refused the print key: make a new one on Canteen → Set up → Printers.'), { fatal: true });
    if (!r.ok) throw new Error(`desk answered ${r.status}`);
    return (await r.json()).data;
  };
  console.log(`Print helper for ${desk}: waiting for kitchen prints…`);
  let quiet = false;
  for (;;) {
    try {
      const jobs = await call('/jobs');
      if (quiet) {
        console.log('Desk reachable again.');
        quiet = false;
      }
      for (const j of jobs) {
        try {
          await send(j.ip, j.port, escpos(j.lines, j.paper, j.reprint));
          await call(`/jobs/${j.id}`, { ok: true });
          console.log(`${new Date().toLocaleTimeString()}  printed ${j.title} on ${j.ip}:${j.port}`);
        } catch (e) {
          console.error(`${new Date().toLocaleTimeString()}  ${j.title}: ${e.message}`);
          await call(`/jobs/${j.id}`, { ok: false, error: e.message }).catch(() => {});
        }
      }
    } catch (e) {
      if (e.fatal) {
        console.error(e.message);
        process.exit(2);
      }
      if (!quiet) console.error(`Desk not reachable (${e.message}); trying again…`);
      quiet = true;
    }
    await new Promise(r => setTimeout(r, every));
  }
}
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) main();
