// Proxy vers Albert. La clé vient de l'en-tête Authorization envoyé par le widget ; elle est relayée, jamais stockée ni journalisée.
import { albertFetch, AlbertError } from './albert.js';

export const MAX_BODY_BYTES = 64 * 1024;
export const MAX_TOKENS_CAP = 4000;
export const DEFAULT_MODEL = process.env.ALBERT_MODEL || 'gpt-oss-120b';
export const FALLBACK_MODEL = process.env.ALBERT_FALLBACK_MODEL || 'gemma-4-31b-it';
const ALLOWED_FIELDS = ['model', 'messages', 'temperature', 'max_tokens', 'response_format'];

const STATUS_BY_KIND = { auth: 401, quota: 429, busy: 503, timeout: 504, network: 502, format: 502, http: 502 };

export function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

export function sendError(res, status, kind, message) {
  sendJson(res, status, { error: { kind, message } });
}

// Lit le corps JSON en refusant au-delà de MAX_BODY_BYTES.
export function readJsonBody(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const tooLarge = () => new AlbertError('too-large', `Requête trop grosse (plus de ${Math.round(limit / 1024)} Ko).`);
    if (Number(req.headers['content-length']) > limit) {
      req.resume(); // on vide le flux sans le garder, pour pouvoir répondre proprement
      return reject(tooLarge());
    }
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size <= limit) chunks.push(chunk);
    });
    req.on('end', () => {
      if (size > limit) return reject(tooLarge());
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null'));
      } catch {
        reject(new AlbertError('bad-request', 'Corps de requête illisible (JSON attendu).'));
      }
    });
    req.on('error', reject);
  });
}

// Ne garde que les champs utiles et plafonne max_tokens : le proxy ne sert qu'à Fennec.
export function sanitizeChatBody(body) {
  if (!body || typeof body !== 'object' || !Array.isArray(body.messages) || body.messages.length === 0) {
    throw new AlbertError('bad-request', 'messages manquant.');
  }
  const clean = {};
  for (const f of ALLOWED_FIELDS) if (body[f] !== undefined) clean[f] = body[f];
  clean.model = typeof clean.model === 'string' && clean.model ? clean.model : DEFAULT_MODEL;
  clean.max_tokens = Math.min(Number(clean.max_tokens) || MAX_TOKENS_CAP, MAX_TOKENS_CAP);
  clean.stream = false;
  return clean;
}

export function bearerKey(req) {
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || '');
  return m ? m[1] : null;
}

// Refuse les appels venus d'une autre origine (le widget et le proxy partagent la même).
export function isSameOrigin(req) {
  const site = req.headers['sec-fetch-site'];
  return site === undefined || site === 'same-origin' || site === 'none';
}

// Limite simple par adresse IP, en mémoire.
export function createRateLimiter({ max = 30, windowMs = 60000, now = Date.now } = {}) {
  const hits = new Map();
  return ip => {
    const t = now();
    const list = (hits.get(ip) || []).filter(x => t - x < windowMs);
    list.push(t);
    hits.set(ip, list);
    return list.length <= max;
  };
}

export function createProxyHandler({ fetchImpl = fetch, timeoutMs = 90000, rateLimit = createRateLimiter() } = {}) {
  return async function handle(req, res, path) {
    if (!isSameOrigin(req)) return sendError(res, 403, 'origin', 'Appel refusé : origine différente du widget.');
    const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress;
    if (!rateLimit(ip)) return sendError(res, 429, 'rate', 'Trop de requêtes, réessayez dans une minute.');
    const apiKey = bearerKey(req);
    if (!apiKey) return sendError(res, 401, 'auth', 'Clé Albert manquante.');

    try {
      if (path === '/models' && req.method === 'GET') {
        const data = await albertFetch('/models', { apiKey, timeoutMs, fetchImpl });
        const models = (data.data || []).filter(m => m.type === 'text-generation' && !/ocr/i.test(m.id)).map(m => m.id);
        return sendJson(res, 200, { models, defaultModel: DEFAULT_MODEL, fallbackModel: FALLBACK_MODEL });
      }
      if (path === '/chat/completions' && req.method === 'POST') {
        const body = sanitizeChatBody(await readJsonBody(req));
        let data;
        try {
          data = await albertFetch('/chat/completions', { apiKey, method: 'POST', body, timeoutMs, fetchImpl });
        } catch (e) {
          // Modèle saturé : un essai sur le modèle de repli.
          if (e.kind !== 'busy' || body.model === FALLBACK_MODEL) throw e;
          data = await albertFetch('/chat/completions', { apiKey, method: 'POST', body: { ...body, model: FALLBACK_MODEL }, timeoutMs, fetchImpl });
        }
        return sendJson(res, 200, data);
      }
      return sendError(res, 404, 'not-found', 'Chemin inconnu.');
    } catch (e) {
      if (e.kind === 'too-large') return sendError(res, 413, e.kind, e.message);
      if (e.kind === 'bad-request') return sendError(res, 400, e.kind, e.message);
      const status = STATUS_BY_KIND[e.kind] || 502;
      return sendError(res, status, e.kind || 'other', e.message || 'Erreur inconnue.');
    }
  };
}
