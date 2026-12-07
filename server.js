// Serveur unique : il sert les fichiers du widget et, à l'étape 2, relaiera les appels à Albert.
// Widget et proxy partagent ainsi la même origine : pas de CORS à gérer.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createProxyHandler } from './lib/proxy.js';

const PUBLIC_DIR = join(fileURLToPath(new URL('.', import.meta.url)), 'public');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
};

// Les pages Grist autorisées à afficher le widget dans un iframe (séparées par des espaces).
export const DEFAULT_FRAME_ANCESTORS = 'https://grist.numerique.gouv.fr';

export function securityHeaders(frameAncestors = DEFAULT_FRAME_ANCESTORS) {
  return {
    'Content-Security-Policy': [
      "default-src 'self'",
      "script-src 'self' https://docs.getgrist.com",
      "style-src 'self'",
      "connect-src 'self'",
      "img-src 'self' data:",
      `frame-ancestors ${frameAncestors}`,
    ].join('; '),
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  };
}

// Le chemin du fichier demandé, ou null s'il sort du dossier public.
export function resolvePublicPath(urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath.split('?')[0]);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  const full = normalize(join(PUBLIC_DIR, relative));
  return full.startsWith(PUBLIC_DIR + sep) ? full : null;
}

export function createApp({ frameAncestors = process.env.FRAME_ANCESTORS || DEFAULT_FRAME_ANCESTORS, proxy = createProxyHandler() } = {}) {
  const headers = securityHeaders(frameAncestors);
  return createServer(async (req, res) => {
    for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);

    const url = req.url.split('?')[0];
    if (url.startsWith('/api/albert/')) return proxy(req, res, url.slice('/api/albert'.length));

    if (req.url === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true }));
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' });
      return res.end();
    }
    const file = resolvePublicPath(req.url);
    if (!file) {
      res.writeHead(404);
      return res.end('Not found');
    }
    try {
      const body = await readFile(file);
      res.writeHead(200, {
        'Content-Type': TYPES[extname(file)] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch {
      res.writeHead(404);
      res.end('Not found');
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT) || 3000;
  createApp().listen(port, () => console.log(`Fennec écoute sur le port ${port}`));
}
