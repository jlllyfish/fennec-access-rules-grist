// Client Albert minimal (API au format OpenAI), utilisable côté serveur et dans les scripts de test.
export const ALBERT_BASE_URL = 'https://albert.api.etalab.gouv.fr/v1';

export class AlbertError extends Error {
  constructor(kind, message, status = null) {
    super(message);
    this.kind = kind; // 'auth' | 'quota' | 'busy' | 'timeout' | 'network' | 'http' | 'format'
    this.status = status;
  }
}

// Message clair à partir du code HTTP. Le corps d'erreur est gardé court et ne contient jamais la clé.
export function errorFromStatus(status, bodyText = '') {
  const detail = String(bodyText).slice(0, 300);
  if (status === 401 || status === 403) return new AlbertError('auth', `Clé Albert refusée (${status}) : absente, fausse ou expirée.`, status);
  if (status === 429) return new AlbertError('quota', 'Quota Albert atteint (429). Réessayez plus tard.', status);
  if (status === 503) return new AlbertError('busy', 'Modèle Albert saturé (503). Essayez un autre modèle.', status);
  return new AlbertError('http', `Erreur Albert ${status} : ${detail}`, status);
}

export async function albertFetch(path, { apiKey, method = 'GET', body, timeoutMs = 60000, baseUrl = ALBERT_BASE_URL, fetchImpl = fetch } = {}) {
  const headers = { Accept: 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res, text;
  try {
    res = await fetchImpl(baseUrl + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
    text = await res.text();
  } catch (e) {
    if (controller.signal.aborted) throw new AlbertError('timeout', `Pas de réponse d'Albert après ${timeoutMs / 1000} s.`);
    throw new AlbertError('network', `Albert injoignable : ${e && e.message}`);
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw errorFromStatus(res.status, text);
  try {
    return JSON.parse(text);
  } catch {
    throw new AlbertError('format', 'Réponse Albert illisible (pas du JSON).', res.status);
  }
}

export async function listModels(opts) {
  const data = await albertFetch('/models', opts);
  return Array.isArray(data.data) ? data.data : [];
}

export function chatModels(models) {
  return models.filter(m => m.type === 'text-generation').map(m => m.id);
}

// Le contenu texte de la réponse, débarrassé d'éventuelles balises ```json.
export function messageContent(completion) {
  const choice = completion && completion.choices && completion.choices[0];
  const message = choice && choice.message;
  const content = message && message.content;
  if (typeof content !== 'string' || !content.trim()) {
    // Diagnostic : un modèle à raisonnement peut épuiser max_tokens avant de répondre.
    const hints = [];
    if (choice && choice.finish_reason) hints.push(`finish_reason=${choice.finish_reason}`);
    if (message && (message.reasoning_content || message.reasoning)) hints.push('raisonnement présent, réponse absente');
    if (message && message.refusal) hints.push(`refus : ${String(message.refusal).slice(0, 100)}`);
    throw new AlbertError('format', `Réponse Albert sans contenu${hints.length ? ` (${hints.join(', ')})` : ''}.`);
  }
  return content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
}
