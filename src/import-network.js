import { lookup } from 'node:dns/promises';
import { BlockList, connect, isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import { createServer } from 'node:http';
import { get } from 'node:https';
import { once } from 'node:events';
import { open } from 'node:fs/promises';
import { requireThat } from './domain.js';

const blocked = new BlockList();
for (const [ip, bits] of [
  ['0.0.0.0',8], ['10.0.0.0',8], ['100.64.0.0',10], ['127.0.0.0',8], ['169.254.0.0',16],
  ['172.16.0.0',12], ['192.0.0.0',24], ['192.0.2.0',24], ['192.88.99.0',24], ['192.168.0.0',16],
  ['198.18.0.0',15], ['198.51.100.0',24], ['203.0.113.0',24], ['224.0.0.0',4], ['240.0.0.0',4]
]) blocked.addSubnet(ip, bits);

export function videoUrl(raw) {
  let url;
  try { url = new URL(raw); } catch {}
  requireThat(typeof raw === 'string' && raw.length <= 4096 && url?.protocol === 'https:' &&
    !url.username && !url.password && !url.port && !isIP(url.hostname) && !url.hostname.includes(':') &&
    url.hostname.includes('.') && !url.hostname.endsWith('.local'), 400, 'Enter a public HTTPS video link.');
  url.hash = '';
  return url;
}
async function address(host) {
  const ips = await lookup(host, { family: 4, all: true });
  const local = Object.values(networkInterfaces()).flat().map(item => item?.address);
  requireThat(ips.length && ips.every(ip => !blocked.check(ip.address) && !local.includes(ip.address)),
    400, 'This address is unavailable for video imports.');
  return ips[0].address;
}

// The extractor can open only public TLS tunnels. Resolve once per connection and dial the checked IP.
export async function extractorProxy(signal) {
  const sockets = new Set();
  let transferred = 0;
  const server = createServer((req, res) => res.writeHead(403).end());
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
  });
  server.on('connect', async (req, client, head) => {
    try {
      if (sockets.size > 16 || transferred > 32 * 1024 ** 2 || !/^[a-z0-9.-]+:443$/i.test(req.url)) throw new Error();
      const host = videoUrl('https://' + req.url).hostname;
      const ip = await address(host);
      if (client.destroyed || signal.aborted) return client.destroy();
      const remote = connect(443, ip);
      remote.on('error', () => client.destroy());
      remote.once('close', () => client.destroy());
      client.once('close', () => remote.destroy());
      remote.on('connect', () => {
        remote.on('data', chunk => {
          transferred += chunk.length;
          if (transferred > 32 * 1024 ** 2) remote.destroy();
        });
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) remote.write(head);
        remote.pipe(client).pipe(remote);
      });
    } catch { client.destroy(); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const close = () => {
    for (const socket of sockets) socket.destroy();
    server.close();
  };
  signal.addEventListener('abort', close, { once: true });
  return { url: 'http://127.0.0.1:' + server.address().port, close() {
    signal.removeEventListener('abort', close);
    close();
  } };
}

export async function download(raw, destination, limit, signal, progress, headers = {}) {
  let url = videoUrl(raw);
  for (let redirects = 0; redirects <= 5; redirects++) {
    const ip = await address(url.hostname);
    const response = await new Promise((resolve, reject) => {
      const req = get(url, { signal, agent: false, family: 4, headers,
        lookup(host, opts, cb) { cb(null, ip, 4); } }, resolve);
      req.on('error', reject);
    });
    if ([301,302,303,307,308].includes(response.statusCode)) {
      response.destroy();
      url = videoUrl(new URL(response.headers.location, url).href);
      headers = {};
      continue;
    }
    const total = Number(response.headers['content-length']) || null;
    if (response.statusCode !== 200 || total > limit) {
      response.destroy();
      throw new Error(total > limit ? 'Video exceeds the file size limit.' : 'The source declined the download.');
    }
    const file = await open(destination, 'wx');
    let bytes = 0;
    let last = 0;
    const start = Date.now();
    try {
      for await (const chunk of response) {
        bytes += chunk.length;
        if (bytes > limit) throw new Error('Video exceeds the file size limit.');
        await file.writeFile(chunk);
        if (Date.now() - last > 400 || bytes === total) {
          last = Date.now();
          progress({ bytes, total, speed: bytes * 1000 / Math.max(1, last - start) });
        }
      }
    } finally { response.destroy(); await file.close(); }
    return bytes;
  }
  throw new Error('The source redirected too many times.');
}
