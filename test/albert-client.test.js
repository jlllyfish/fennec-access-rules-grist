import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadKey, saveKey, isRemembered, callProxy, testConnection } from '../public/js/albert-client.js';

function memStorage() {
  const m = new Map();
  return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), m };
}

test('clé en session par défaut, en local si « se souvenir »', () => {
  const s = { session: memStorage(), local: memStorage() };
  saveKey('sk-a', false, s);
  assert.equal(s.session.getItem('fennec.albertKey'), 'sk-a');
  assert.equal(s.local.getItem('fennec.albertKey'), null);
  assert.equal(loadKey(s), 'sk-a');
  saveKey('sk-b', true, s);
  assert.equal(s.session.getItem('fennec.albertKey'), null);
  assert.equal(isRemembered(s), true);
  saveKey('', false, s);
  assert.equal(loadKey(s), '');
});

const respond = (status, body) => async () => new Response(JSON.stringify(body), { status });

test('callProxy : erreur du proxy remontée avec son type', async () => {
  await assert.rejects(callProxy('/models', { key: 'k', fetchImpl: respond(401, { error: { kind: 'auth', message: 'Clé refusée' } }) }), e => e.kind === 'auth' && e.status === 401);
  await assert.rejects(callProxy('/models', { key: 'k', fetchImpl: async () => { throw new TypeError('x'); } }), e => e.kind === 'network');
});

test('callProxy : chemin relatif (même origine) et clé en Bearer', async () => {
  let seen;
  await callProxy('/models', { key: 'sk-z', fetchImpl: async (url, init) => { seen = { url, init }; return new Response('{}'); } });
  assert.equal(seen.url, 'api/albert/models');
  assert.equal(seen.init.headers.Authorization, 'Bearer sk-z');
});

test('testConnection : succès, puis réponse non JSON', async () => {
  const albert = content => async url =>
    String(url).endsWith('/models')
      ? new Response(JSON.stringify({ models: ['gpt-oss-120b', 'gemma-4-31b-it'], defaultModel: 'gpt-oss-120b' }))
      : new Response(JSON.stringify({ model: 'gemma-4-31b-it', choices: [{ message: { content } }] }));
  let t = 0;
  const r = await testConnection({ key: 'k', model: 'gemma-4-31b-it', fetchImpl: albert('{"ok": true}'), now: () => (t += 500) });
  assert.deepEqual(r, { models: ['gpt-oss-120b', 'gemma-4-31b-it'], model: 'gemma-4-31b-it', ms: 500 });
  await assert.rejects(testConnection({ key: 'k', fetchImpl: albert('bonjour') }), e => e.kind === 'format');
  await assert.rejects(testConnection({ key: '', fetchImpl: albert('') }), e => e.kind === 'auth');
});
