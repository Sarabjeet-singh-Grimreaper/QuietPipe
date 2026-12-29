import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const files = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/rnnoise/index.js', ['node_modules/@sapphi-red/web-noise-suppressor/dist/index.js', 'text/javascript; charset=utf-8']],
  ['/rnnoise/worklet.js', ['node_modules/@sapphi-red/web-noise-suppressor/dist/rnnoise/workletProcessor.js', 'text/javascript; charset=utf-8']],
  ['/rnnoise/rnnoise.wasm', ['node_modules/@sapphi-red/web-noise-suppressor/dist/rnnoise.wasm', 'application/wasm']],
  ['/rnnoise/rnnoise_simd.wasm', ['node_modules/@sapphi-red/web-noise-suppressor/dist/rnnoise_simd.wasm', 'application/wasm']],
]);
const server = createServer(async (req, res) => {
  const entry = files.get(new URL(req.url, 'http://localhost').pathname);
  if (!entry || !['GET', 'HEAD'].includes(req.method)) { res.writeHead(404).end('Not found'); return; }
  try {
    const body = await readFile(fileURLToPath(new URL(entry[0], import.meta.url)));
    res.writeHead(200, { 'Content-Type': entry[1], 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch { res.writeHead(500).end('Unable to load application'); }
});
const port = Number(process.env.PORT || 4173);
server.listen(port, '127.0.0.1', () => console.log(`Clear Mic Lab: http://localhost:${port}`));
