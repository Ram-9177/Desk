// Outbound requests to addresses an admin types in (the AI provider, a mail-desk app's webhook, the Power Automate
// flow) go through guardedFetch: it refuses the server itself, the private network and the cloud metadata service.
// The check runs on the address the name resolves to, at the moment of connecting, so a public-looking name that
// points inside (127.0.0.1.nip.io, a decimal IP, DNS that changes its answer between check and use) is refused too.
//
// ALLOW_PRIVATE_URLS=1 turns the check off (the tests' local stubs, a self-hosted AI on the same network).
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';

const BLOCK4 = new net.BlockList(),
  BLOCK6 = new net.BlockList(); // separate lists: one list would match every IPv4 address against ::ffff:0:0/96
for (const [a, p] of [
  ['0.0.0.0', 8], // "this network"
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local: the cloud metadata service lives here
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, broadcast
])
  BLOCK4.addSubnet(a as string, p as number, 'ipv4');
for (const [a, p] of [
  ['::', 127], // unspecified and loopback
  ['::ffff:0:0', 96], // IPv4-mapped: the IPv4 address is checked on its own instead
  ['64:ff9b::', 96], // NAT64
  ['100::', 64],
  ['2001:db8::', 32],
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['ff00::', 8], // multicast
])
  BLOCK6.addSubnet(a as string, p as number, 'ipv6');

/** Is this IP address on the public internet (not this server, not a private or reserved range)? */
export function isPublicIp(ip) {
  const v4 = /^(?:::ffff:|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (v4) return isPublicIp(v4[1]);
  if (net.isIPv4(ip)) return !BLOCK4.check(ip, 'ipv4');
  if (net.isIPv6(ip)) return !BLOCK6.check(ip, 'ipv6');
  return false;
}

export const allowPrivateUrls = () => process.env.ALLOW_PRIVATE_URLS === '1';

const refused = (host, ip) =>
  Object.assign(new Error(`${host} points to a private or internal address (${ip}): ONE Desk only connects to addresses on the internet`), {
    code: 'EPRIVATEADDR',
  });

// dns.lookup that refuses names resolving to a non-public address (all answers are checked, the first is used)
const guardedLookup = ok => (hostname, options, cb) => {
  dns.lookup(hostname, { ...options, all: true }, (err, addrs: dns.LookupAddress[]) => {
    if (err) return cb(err);
    const bad = addrs.find(a => !ok(a.address));
    if (bad || !addrs.length) return cb(refused(hostname, bad?.address || 'none'));
    if (options.all) cb(null, addrs);
    else cb(null, addrs[0].address, addrs[0].family);
  });
};

/** Is this URL one guardedFetch would try? (a quick check for forms; the real one happens when connecting) */
export function urlAllowed(url) {
  let u;
  try {
    u = new URL(String(url));
  } catch {
    return false;
  }
  if (!/^https?:$/.test(u.protocol)) return false;
  if (allowPrivateUrls()) return true;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) return isPublicIp(host);
  return !/^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(host);
}

/**
 * fetch() for addresses that come from settings. Same call shape and a real Response back, but: only http(s), never
 * a private/internal address, redirects are not followed (a 3xx comes back as it is), and the answer is capped.
 */
export function guardedFetch(url, init: Obj = {}, { maxBytes = 10 * 1024 * 1024, ok = isPublicIp }: Obj = {}): Promise<any> {
  // ok: which addresses may be reached (the tests widen it to reach their local stub through this same code)
  if (allowPrivateUrls()) return fetch(url, init);
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(String(url));
    } catch {
      return reject(new TypeError('Invalid URL'));
    }
    if (!/^https?:$/.test(u.protocol)) return reject(new TypeError('Only http:// and https:// addresses'));
    const host = u.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host) && !ok(host)) return reject(refused(host, host)); // an IP is connected to without a lookup
    const signal = init.signal;
    if (signal?.aborted) return reject(signal.reason);

    const headers = { 'accept-encoding': 'identity' }; // the body is handed back as it arrives: no gzip to undo
    new Headers(init.headers || {}).forEach((v, k) => (headers[k] = v));
    let body = init.body;
    if (body instanceof ArrayBuffer) body = Buffer.from(body);
    else if (body instanceof URLSearchParams) body = body.toString();
    if (body != null && typeof body !== 'string' && !(body instanceof Uint8Array)) return reject(new TypeError('Unsupported request body'));
    if (body != null) headers['content-length'] = String(Buffer.byteLength(body));

    let done = false;
    const fail = e => {
      if (done) return;
      done = true;
      req.destroy();
      reject(e);
    };
    const req = (u.protocol === 'https:' ? https : http).request(u, { method: init.method || 'GET', headers, lookup: guardedLookup(ok) }, res => {
      const chunks: any[] = [];
      let n = 0;
      res.on('data', c => {
        n += c.length;
        if (n > maxBytes) fail(new Error('The answer is too large'));
        else chunks.push(c);
      });
      res.on('error', fail);
      res.on('end', () => {
        if (done) return;
        done = true;
        const h = new Headers();
        for (const [k, v] of Object.entries(res.headers)) for (const x of [].concat(v)) h.append(k, x);
        const status = res.statusCode,
          empty = [204, 205, 304].includes(status) || (init.method || 'GET').toUpperCase() === 'HEAD';
        resolve(new Response(empty ? null : Buffer.concat(chunks), { status, statusText: res.statusMessage, headers: h }));
      });
    });
    req.on('error', fail);
    signal?.addEventListener('abort', () => fail(signal.reason), { once: true });
    if (body != null) req.write(body);
    req.end();
  });
}
