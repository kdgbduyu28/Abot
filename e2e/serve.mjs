// Serves dist-e2e on :8081 the way Cloudflare Pages does (/r is r.html), without the
// _headers file: its CSP reports would go to a live site.
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../dist-e2e', import.meta.url));
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
};

if (!existsSync(join(ROOT, 'index.html'))) {
  console.error('No dist-e2e build. Run: npm run e2e:build');
  process.exit(1);
}

function find(pathname) {
  const path = normalize(join(ROOT, pathname));
  if (path !== ROOT && !path.startsWith(ROOT + sep)) return null;
  return [path, `${path}.html`, join(path, 'index.html')].find((p) => existsSync(p) && statSync(p).isFile()) ?? null;
}

createServer((req, res) => {
  let file = null;
  try {
    file = find(decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname));
  } catch {
    // Malformed URL: 404 below.
  }
  if (!file) {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
    return;
  }
  res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
  createReadStream(file).pipe(res);
}).listen(8081, '127.0.0.1');
