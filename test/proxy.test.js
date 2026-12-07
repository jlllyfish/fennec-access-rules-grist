import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.js';
import { createProxyHandler, sanitizeChatBody, createRateLimiter, MAX_TOKENS_CAP } from '../lib/proxy.js';

const KEY = 'sk-proxy-secret-9876';

// Un faux Albert : répond selon le chemin et garde les requêtes reçues.
function fakeAlbert(handler) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const call = { url, init, body: init.body ? JSON.parse(init.body) : undefined };
    calls.push(call);
    const { status = 200, body } = handler(call, calls.length);
    return new Response(JSON.stringify(body), { status });
  };
  return { calls, fetchImpl };
}

async function withApp(albert, fn, proxyOpts = {}) {
  const logs = [];
  const origLog = console.log, origErr = console.error;
  console.log = (...a) => logs.push(a.join(' '));
  console.error = (...a) => logs.push(a.join(' '));
  const server = createApp({ proxy: createProxyHandler({ fetchImpl: albert.fetchImpl, ...proxyOpts }) });
  await new Promise(r => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base, logs);
  } finally {
    console.log = origLog;
    console.error = origErr;
    server.close();
  }
}

const MODELS = { data: [{ id: 'gpt-oss-120b', type: 'text-generation' }, { id: 'lightonocr-3-4b', type: 'text-generation' }, { id: 'emb', type: 'text-embeddings-inference' }] };
const chat = (key = KEY, body = { messages: [{ role: 'user', content: 'x' }] }, extra = {}) => ({
  method: 'POST',
  headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...extra },
  body: JSON.stringify(body),
});

test('GET /models : relaie la clé et filtre les modèles', async () => {
  const albert = fakeAlbert(() => ({ body: MODELS }));
  await withApp(albert, async base => {
    const res = await fetch(base + '/api/albert/models', { headers: { Authorization: `Bearer ${KEY}` } });
    const data = await res.json();
    assert.equal(res.status, 200);
    assert.deepEqual(data.models, ['gpt-oss-120b']);
    assert.equal(data.defaultModel, 'gpt-oss-120b');
    assert.equal(albert.calls[0].init.headers.Authorization, `Bearer ${KEY}`);
    assert.equal(res.headers.get('access-control-allow-origin'), null);
  });
});

test('sans clé : 401 sans appeler Albert', async () => {
  const albert = fakeAlbert(() => ({ body: MODELS }));
  await withApp(albert, async base => {
    const res = await fetch(base + '/api/albert/models');
    assert.equal(res.status, 401);
    assert.equal((await res.json()).error.kind, 'auth');
    assert.equal(albert.calls.length, 0);
  });
});

test('clé refusée par Albert : 401, la clé n\'apparaît ni dans la réponse ni dans les logs', async () => {
  const albert = fakeAlbert(() => ({ status: 401, body: { detail: 'Invalid API key' } }));
  await withApp(albert, async (base, logs) => {
    const res = await fetch(base + '/api/albert/chat/completions', chat());
    const text = await res.text();
    assert.equal(res.status, 401);
    assert.ok(!text.includes(KEY));
    assert.ok(!logs.join('\n').includes(KEY));
  });
});

test('autre origine : 403', async () => {
  const albert = fakeAlbert(() => ({ body: MODELS }));
  await withApp(albert, async base => {
    const res = await fetch(base + '/api/albert/models', { headers: { Authorization: `Bearer ${KEY}`, 'Sec-Fetch-Site': 'cross-site' } });
    assert.equal(res.status, 403);
    assert.equal(albert.calls.length, 0);
  });
});

test('chemin inconnu : 404 ; OPTIONS (pré-vol CORS) : refusé', async () => {
  const albert = fakeAlbert(() => ({ body: {} }));
  await withApp(albert, async base => {
    assert.equal((await fetch(base + '/api/albert/embeddings', chat())).status, 404);
    const pre = await fetch(base + '/api/albert/chat/completions', { method: 'OPTIONS', headers: { Authorization: `Bearer ${KEY}` } });
    assert.equal(pre.status, 404);
    assert.equal(pre.headers.get('access-control-allow-origin'), null);
    assert.equal(albert.calls.length, 0);
  });
});

test('corps trop gros : 413 ; JSON illisible : 400', async () => {
  const albert = fakeAlbert(() => ({ body: {} }));
  await withApp(albert, async base => {
    const big = { messages: [{ role: 'user', content: 'x'.repeat(70 * 1024) }] };
    assert.equal((await fetch(base + '/api/albert/chat/completions', chat(KEY, big))).status, 413);
    const bad = await fetch(base + '/api/albert/chat/completions', { ...chat(), body: '{pas du json' });
    assert.equal(bad.status, 400);
    assert.equal(albert.calls.length, 0);
  });
});

test('modèle saturé (503) : un essai sur le modèle de repli', async () => {
  const albert = fakeAlbert((call, n) => (n === 1 ? { status: 503, body: { detail: 'Model is too busy' } } : { body: { model: call.body.model, choices: [{ message: { content: '{}' } }] } }));
  await withApp(albert, async base => {
    const res = await fetch(base + '/api/albert/chat/completions', chat());
    assert.equal(res.status, 200);
    assert.equal(albert.calls.length, 2);
    assert.equal(albert.calls[1].body.model, 'gemma-4-31b-it');
  });
});

test('quota (429) et délai dépassé (504)', async () => {
  await withApp(fakeAlbert(() => ({ status: 429, body: {} })), async base => {
    assert.equal((await fetch(base + '/api/albert/chat/completions', chat())).status, 429);
  });
  const slow = { fetchImpl: (url, init) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted')))) };
  await withApp(slow, async base => {
    const res = await fetch(base + '/api/albert/chat/completions', chat());
    assert.equal(res.status, 504);
    assert.equal((await res.json()).error.kind, 'timeout');
  }, { timeoutMs: 30 });
});

test('limite de débit par IP', async () => {
  const albert = fakeAlbert(() => ({ body: MODELS }));
  await withApp(albert, async base => {
    const get = () => fetch(base + '/api/albert/models', { headers: { Authorization: `Bearer ${KEY}` } });
    assert.equal((await get()).status, 200);
    assert.equal((await get()).status, 200);
    assert.equal((await get()).status, 429);
  }, { rateLimit: createRateLimiter({ max: 2 }) });
});

test('sanitizeChatBody : champs filtrés, max_tokens plafonné, pas de streaming', () => {
  const clean = sanitizeChatBody({ messages: [{ role: 'user', content: 'x' }], max_tokens: 99999, stream: true, tools: [1], n: 5 });
  assert.deepEqual(Object.keys(clean).sort(), ['max_tokens', 'messages', 'model', 'stream']);
  assert.equal(clean.max_tokens, MAX_TOKENS_CAP);
  assert.equal(clean.stream, false);
  assert.equal(clean.model, 'gpt-oss-120b');
  assert.throws(() => sanitizeChatBody({}), e => e.kind === 'bad-request');
});
