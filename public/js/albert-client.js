// Appels à Albert depuis le widget, via le proxy du même serveur (pas de CORS).
// La clé reste dans ce navigateur : sessionStorage par défaut, localStorage si « se souvenir » est coché.
// Elle n'est jamais mise dans les options du widget, qui sont enregistrées dans le document Grist.

const KEY_NAME = 'fennec.albertKey';
const MODEL_NAME = 'fennec.albertModel';

export function loadKey(storage = { session: globalThis.sessionStorage, local: globalThis.localStorage }) {
  return storage.session.getItem(KEY_NAME) || storage.local.getItem(KEY_NAME) || '';
}

export function saveKey(key, remember, storage = { session: globalThis.sessionStorage, local: globalThis.localStorage }) {
  storage.session.removeItem(KEY_NAME);
  storage.local.removeItem(KEY_NAME);
  if (!key) return;
  (remember ? storage.local : storage.session).setItem(KEY_NAME, key);
}

export function isRemembered(storage = { local: globalThis.localStorage }) {
  return Boolean(storage.local.getItem(KEY_NAME));
}

export const loadModel = (storage = globalThis.localStorage) => storage.getItem(MODEL_NAME) || '';
export const saveModel = (model, storage = globalThis.localStorage) => storage.setItem(MODEL_NAME, model);

export class ProxyError extends Error {
  constructor(kind, message, status) {
    super(message);
    this.kind = kind;
    this.status = status;
  }
}

export async function callProxy(path, { key, method = 'GET', body, fetchImpl = fetch, timeoutMs = 120000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  try {
    res = await fetchImpl(`api/albert${path}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
  } catch {
    throw controller.signal.aborted
      ? new ProxyError('timeout', 'Pas de réponse du serveur Fennec.')
      : new ProxyError('network', 'Serveur Fennec injoignable (réseau coupé ?).');
  } finally {
    clearTimeout(timer);
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* corps vide ou illisible */
  }
  if (!res.ok) {
    const err = (data && data.error) || {};
    throw new ProxyError(err.kind || 'http', err.message || `Erreur ${res.status}.`, res.status);
  }
  return data;
}

const PING_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['ok'],
  properties: { ok: { type: 'boolean' } },
};

// Test de connexion : liste des modèles, puis un petit appel avec réponse JSON imposée.
export async function testConnection({ key, model, fetchImpl = fetch, now = () => performance.now() }) {
  if (!key) throw new ProxyError('auth', 'Saisissez une clé Albert.');
  const { models, defaultModel } = await callProxy('/models', { key, fetchImpl });
  const chosen = model && models.includes(model) ? model : defaultModel;
  const start = now();
  const completion = await callProxy('/chat/completions', {
    key,
    method: 'POST',
    fetchImpl,
    body: {
      model: chosen,
      temperature: 0,
      max_tokens: 200,
      messages: [{ role: 'user', content: 'Réponds {"ok": true} en JSON.' }],
      response_format: { type: 'json_schema', json_schema: { name: 'ping', strict: true, schema: PING_SCHEMA } },
    },
  });
  const ms = Math.round(now() - start);
  const content = completion && completion.choices && completion.choices[0] && completion.choices[0].message && completion.choices[0].message.content;
  let parsed = null;
  try {
    parsed = JSON.parse(String(content || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
  } catch {
    /* traité ci-dessous */
  }
  if (!parsed || parsed.ok !== true) throw new ProxyError('format', 'Albert a répondu, mais pas au format JSON attendu.');
  return { models, model: completion.model || chosen, ms };
}

export const ERROR_HINTS = {
  auth: 'Clé refusée : vérifiez-la, elle a peut-être expiré.',
  quota: 'Quota Albert atteint : réessayez plus tard.',
  rate: 'Trop de requêtes : attendez une minute.',
  busy: 'Les modèles Albert sont saturés : réessayez dans un instant.',
  timeout: "Albert met trop de temps à répondre : réessayez ou choisissez un modèle plus rapide.",
  network: 'Connexion impossible : vérifiez votre réseau.',
};
