import { createServer, request } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
// Serves the test build like Cloudflare serves the real site: the website and /api on one address (so the app signs
// in with its HttpOnly cookie), and the security headers from mobile/public/_headers (so the tests run under the
// real Content-Security-Policy).
const root = resolve('mobile/dist-test'), API = { host:'127.0.0.1', port:3012 };
const types = { '.html':'text/html', '.js':'application/javascript', '.css':'text/css', '.png':'image/png', '.svg':'image/svg+xml', '.json':'application/json', '.webmanifest':'application/manifest+json' };
// The "/*" block of _headers (the rules for every page): one "Name: value" per indented line under it.
const headers = [];
let inAll = false;
for (const line of (await readFile(resolve(root, '_headers'), 'utf8').catch(() => '')).split(/\r?\n/)) {
  if (/^\S/.test(line)) inAll = line.trim() === '/*';
  else if (inAll && /^\s+\S+:/.test(line)) { const i = line.indexOf(':'); headers.push([line.slice(0, i).trim(), line.slice(i + 1).trim()]); }
}
createServer(async (req,res) => {
  if (req.url.startsWith('/api/')) {
    const upstream = request({ ...API, path:req.url, method:req.method, headers:req.headers }, answer => { res.writeHead(answer.statusCode ?? 502, answer.headers); answer.pipe(res); });
    upstream.on('error', () => { res.writeHead(502).end(); });
    req.pipe(upstream); return;
  }
  try {
    const path = resolve(root, '.' + decodeURIComponent(new URL(req.url,'http://localhost').pathname));
    if (path !== root && !path.startsWith(root+sep)) { res.writeHead(403).end(); return; }
    const file = path === root ? resolve(root,'index.html') : path;
    if (file.endsWith(`${sep}_headers`)) { res.writeHead(404).end(); return; } // Like Cloudflare: read, never served.
    const body = await readFile(file);
    res.setHeader('Content-Type',types[extname(file)] ?? 'application/octet-stream');
    for (const [name, value] of headers) res.setHeader(name, value);
    res.end(body);
  } catch { res.writeHead(404).end(); }
}).listen(5188,'127.0.0.1');
