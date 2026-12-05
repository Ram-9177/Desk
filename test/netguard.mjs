// Outbound address guard (netguard.js): admin-typed addresses (AI provider, app webhooks, the Power Automate flow)
// must never reach this server, its private network or the cloud metadata service, however the address is written.
// No database needed. Run with: npm run test:net
import http from 'node:http';
import { isPublicIp, urlAllowed, guardedFetch } from '../src/lib/netguard.ts';

delete process.env.ALLOW_PRIVATE_URLS;
let pass = 0,
  fail = 0;
const ok = (cond, name) => {
  if (cond) pass++;
  else fail++;
  console.log(`  ${cond ? '✓' : '✗'} ${name}`);
};
const refusedFor = async (url, init) => {
  try {
    await guardedFetch(url, { signal: AbortSignal.timeout(5000), ...init });
    return 'connected';
  } catch (e) {
    return e.code || e.name || e.message;
  }
};

// a local server standing in for something inside the network: the guard must never reach it
let hits = 0;
const srv = http.createServer((req, res) => {
  hits++;
  let body = '';
  req.on('data', c => (body += c));
  req.on('end', () => {
    if (req.url === '/redirect') return res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' }).end();
    if (req.url === '/slow') return setTimeout(() => res.end('late'), 3000);
    if (req.url === '/big') return res.end(Buffer.alloc(3000, 'x'));
    res.writeHead(201, { 'content-type': 'application/json', 'x-echo': req.headers['x-test'] || '' });
    res.end(JSON.stringify({ method: req.method, body }));
  });
});
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const port = srv.address().port;

console.log('Which addresses count as on the internet');
for (const ip of [
  '127.0.0.1',
  '10.1.2.3',
  '172.16.0.9',
  '192.168.1.1',
  '169.254.169.254',
  '100.64.0.1',
  '0.0.0.0',
  '::1',
  '::',
  'fe80::1',
  'fd00::1',
  '::ffff:127.0.0.1',
  '::ffff:7f00:1',
  '::ffff:169.254.169.254',
  '224.0.0.1',
])
  ok(!isPublicIp(ip), `${ip} is internal`);
for (const ip of ['8.8.8.8', '13.205.127.184', '1.1.1.1', '2606:4700:4700::1111']) ok(isPublicIp(ip), `${ip} is public`);

console.log('Addresses typed into a form');
for (const u of [
  'http://localhost:4300/',
  'http://127.0.0.1/',
  'http://2130706433/', // 127.0.0.1 written as one number
  'http://0x7f.1/', // and in hex
  'http://[::1]/',
  'http://[::ffff:127.0.0.1]/',
  'http://169.254.169.254/latest/meta-data/',
  'https://10.0.0.5/hook',
  'http://db.internal/',
  'http://printer.local/',
  'file:///etc/passwd',
  'ftp://example.com/',
  'not a url',
])
  ok(!urlAllowed(u), `refused: ${u}`);
for (const u of ['https://api.openai.com/v1', 'https://prod-12.centralindia.logic.azure.com/workflows/x', 'https://hooks.example.com/a'])
  ok(urlAllowed(u), `allowed: ${u}`);

console.log('Connecting: the check runs on the address the name resolves to');
const before = hits;
for (const u of [
  `http://127.0.0.1:${port}/`,
  `http://localhost:${port}/`,
  `http://[::ffff:127.0.0.1]:${port}/`,
  `http://2130706433:${port}/`,
  'http://169.254.169.254/latest/api/token',
])
  ok((await refusedFor(u, { method: 'PUT' })) === 'EPRIVATEADDR', `not connected: ${u}`);
ok(hits === before, 'the local server was never reached');
ok((await refusedFor('file:///etc/passwd')) === 'TypeError', 'file:// refused');

console.log('The request itself (the test lets this one local address through)');
const local = { ok: ip => ip === '127.0.0.1' };
let r = await guardedFetch(
  `http://127.0.0.1:${port}/echo`,
  { method: 'POST', headers: { 'x-test': 'hi', 'content-type': 'application/json' }, body: '{"a":1}' },
  local,
);
const j = await r.json();
ok(r.status === 201 && r.headers.get('x-echo') === 'hi' && j.method === 'POST' && j.body === '{"a":1}', 'POST: status, headers and body as fetch gives them');
r = await guardedFetch(`http://127.0.0.1:${port}/redirect`, {}, local);
ok(r.status === 302 && hits === before + 2, 'a redirect is handed back, not followed (it pointed at the metadata service)');
let e = await guardedFetch(`http://127.0.0.1:${port}/slow`, { signal: AbortSignal.timeout(300) }, local).catch(x => x);
ok(e?.name === 'TimeoutError', 'a timeout ends the request as fetch does (TimeoutError)');
e = await guardedFetch(`http://127.0.0.1:${port}/big`, {}, { ...local, maxBytes: 1000 }).catch(x => x);
ok(/too large/.test(e?.message), 'an answer over the size cap is refused');

srv.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
