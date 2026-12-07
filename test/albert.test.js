import { test } from 'node:test';
import assert from 'node:assert/strict';
import { albertFetch, listModels, chatModels, messageContent, errorFromStatus } from '../lib/albert.js';
import { validateProbe } from '../lib/probe-schema.js';
import { oneRun, stats, chatBody } from '../scripts/albert-check.mjs';

const KEY = 'sk-test-secret-1234';
const fakeFetch = (status, body, seen = []) => async (url, init) => {
  seen.push({ url, init });
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
};

test('envoie la clé en Bearer et lit les modèles de chat', async () => {
  const seen = [];
  const models = await listModels({
    apiKey: KEY,
    fetchImpl: fakeFetch(200, { data: [{ id: 'chat-a', type: 'text-generation' }, { id: 'emb', type: 'text-embeddings-inference' }] }, seen),
  });
  assert.equal(seen[0].url, 'https://albert.api.etalab.gouv.fr/v1/models');
  assert.equal(seen[0].init.headers.Authorization, `Bearer ${KEY}`);
  assert.deepEqual(chatModels(models), ['chat-a']);
});

test('sans clé, aucun en-tête Authorization', async () => {
  const seen = [];
  await listModels({ fetchImpl: fakeFetch(200, { data: [] }, seen) });
  assert.equal(seen[0].init.headers.Authorization, undefined);
});

test('traduit les codes HTTP en erreurs lisibles', () => {
  assert.equal(errorFromStatus(401).kind, 'auth');
  assert.equal(errorFromStatus(403).kind, 'auth');
  assert.equal(errorFromStatus(429).kind, 'quota');
  assert.equal(errorFromStatus(503).kind, 'busy');
  assert.equal(errorFromStatus(500, 'x'.repeat(1000)).message.length < 400, true);
});

test('erreur 401 : le message ne contient pas la clé', async () => {
  await assert.rejects(
    albertFetch('/models', { apiKey: KEY, fetchImpl: fakeFetch(401, { detail: 'Invalid key' }) }),
    e => e.kind === 'auth' && !e.message.includes(KEY),
  );
});

test('réseau coupé et délai dépassé', async () => {
  await assert.rejects(albertFetch('/models', { fetchImpl: async () => { throw new TypeError('fetch failed'); } }), e => e.kind === 'network');
  const slow = (url, init) => new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
  await assert.rejects(albertFetch('/models', { timeoutMs: 20, fetchImpl: slow }), e => e.kind === 'timeout');
});

test('réponse non JSON', async () => {
  await assert.rejects(albertFetch('/models', { fetchImpl: fakeFetch(200, '<html>') }), e => e.kind === 'format');
});

test('messageContent retire les balises ```json', () => {
  const c = content => ({ choices: [{ message: { content } }] });
  assert.equal(messageContent(c('```json\n{"a":1}\n```')), '{"a":1}');
  assert.equal(messageContent(c(' {"a":1} ')), '{"a":1}');
  assert.throws(() => messageContent({ choices: [] }), e => e.kind === 'format');
});

test('validateProbe', () => {
  assert.deepEqual(validateProbe({ rules: [{ table: 'Agents', columns: 'Salaire', condition: "'RH' not in user.Groupes", permissions: '-R' }] }), []);
  assert.ok(validateProbe({ rules: [{ table: 'Agents' }] }).length > 0);
  assert.ok(validateProbe({ rules: [], extra: 1 }).length > 0);
  assert.ok(validateProbe([]).length > 0);
});

test('chatBody demande un json_schema strict', () => {
  const b = chatBody('m');
  assert.equal(b.response_format.type, 'json_schema');
  assert.equal(b.response_format.json_schema.strict, true);
});

test('oneRun : valide, JSON cassé, schéma faux, 503', async () => {
  const reply = content => fakeFetch(200, { choices: [{ message: { content } }] });
  const good = JSON.stringify({ rules: [{ table: 'Agents', columns: 'Salaire', condition: 'True', permissions: '-R' }] });
  assert.equal((await oneRun('m', { apiKey: KEY, fetchImpl: reply(good) })).ok, true);
  assert.equal((await oneRun('m', { apiKey: KEY, fetchImpl: reply('pas du json') })).kind, 'json');
  assert.equal((await oneRun('m', { apiKey: KEY, fetchImpl: reply('{"rules":[{}]}') })).kind, 'schema');
  assert.equal((await oneRun('m', { apiKey: KEY, fetchImpl: fakeFetch(503, 'busy') })).kind, 'busy');
});

test('stats', () => {
  const s = stats([{ ok: true, ms: 100 }, { ok: true, ms: 300 }, { ok: false, ms: 200, kind: 'busy' }]);
  assert.deepEqual(s, { total: 3, valid: 2, medianMs: 200, p90Ms: 300, failures: { busy: 1 } });
});

test('messageContent explique une réponse vide (modèle à raisonnement)', () => {
  assert.throws(
    () => messageContent({ choices: [{ finish_reason: 'length', message: { content: null, reasoning_content: '...' } }] }),
    e => e.kind === 'format' && /finish_reason=length/.test(e.message) && /raisonnement/.test(e.message),
  );
});

test('isCandidate écarte les modèles OCR', async () => {
  const { isCandidate } = await import('../scripts/albert-check.mjs');
  assert.equal(isCandidate('lightonocr-3-4b'), false);
  assert.equal(isCandidate('gpt-oss-120b'), true);
});
