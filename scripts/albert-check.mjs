#!/usr/bin/env node
// Étape 1 du plan : vérifier la connexion à Albert depuis un poste, hors navigateur.
// Usage : ALBERT_API_KEY=sk-... node scripts/albert-check.mjs [--model ID] [--runs 20] [--timeout 60]
//         ALBERT_API_KEY=sk-... node scripts/albert-check.mjs --compare [--runs 5]   (tous les modèles de chat)
// La clé n'est jamais affichée.
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { albertFetch, listModels, chatModels, messageContent, AlbertError } from '../lib/albert.js';
import { PROBE_SCHEMA, PROBE_MESSAGES, validateProbe } from '../lib/probe-schema.js';

export function chatBody(model) {
  return {
    model,
    messages: PROBE_MESSAGES,
    temperature: 0,
    max_tokens: 4000, // marge pour les modèles à raisonnement
    response_format: { type: 'json_schema', json_schema: { name: 'fennec_probe', strict: true, schema: PROBE_SCHEMA } },
  };
}

// Un appel complet : envoi, lecture, validation. Ne lève jamais : renvoie un résultat.
export async function oneRun(model, opts) {
  const start = Date.now();
  try {
    const completion = await albertFetch('/chat/completions', { ...opts, method: 'POST', body: chatBody(model) });
    const ms = Date.now() - start;
    let parsed;
    try {
      parsed = JSON.parse(messageContent(completion));
    } catch (e) {
      return { ok: false, ms, kind: 'json', detail: e instanceof AlbertError ? e.message : 'JSON invalide' };
    }
    const problems = validateProbe(parsed);
    return problems.length ? { ok: false, ms, kind: 'schema', detail: problems.join(' ; '), parsed } : { ok: true, ms, parsed, usage: completion.usage };
  } catch (e) {
    return { ok: false, ms: Date.now() - start, kind: e.kind || 'other', detail: e.message, status: e.status };
  }
}

export function stats(runs) {
  const times = runs.map(r => r.ms).sort((a, b) => a - b);
  const pick = q => (times.length ? times[Math.min(times.length - 1, Math.floor(q * times.length))] : null);
  const failures = {};
  for (const r of runs) if (!r.ok) failures[r.kind] = (failures[r.kind] || 0) + 1;
  return { total: runs.length, valid: runs.filter(r => r.ok).length, medianMs: pick(0.5), p90Ms: pick(0.9), failures };
}

async function expectAuthError(label, apiKey, base) {
  try {
    await listModels({ ...base, apiKey });
    return { label, ok: false, detail: 'accepté alors que la clé est absente ou fausse' };
  } catch (e) {
    return { label, ok: e.kind === 'auth', detail: `${e.status ?? '-'} ${e.message}` };
  }
}

// Les modèles d'OCR sont listés en text-generation mais ne servent pas ici.
export const isCandidate = id => !/ocr/i.test(id);

async function compareModels(models, opts, n) {
  console.log(`\nComparaison : ${n} appel(s) par modèle`);
  const rows = [];
  for (const model of models.filter(isCandidate)) {
    process.stdout.write(`${model} `);
    const runs = [];
    for (let i = 0; i < n; i++) {
      const r = await oneRun(model, opts);
      runs.push(r);
      process.stdout.write(r.ok ? '.' : r.kind[0]);
    }
    const s = stats(runs);
    const firstError = runs.find(r => !r.ok);
    rows.push({ modèle: model, valides: `${s.valid}/${s.total}`, 'médiane ms': s.medianMs, 'p90 ms': s.p90Ms, 'première erreur': firstError ? firstError.detail.slice(0, 80) : '' });
    console.log();
  }
  console.table(rows);
  process.exit(0);
}

async function main() {
  const { values } = parseArgs({
    options: {
      model: { type: 'string' },
      runs: { type: 'string' },
      timeout: { type: 'string', default: '90' },
      compare: { type: 'boolean', default: false },
    },
  });
  const apiKey = process.env.ALBERT_API_KEY;
  if (!apiKey) {
    console.error('Définissez ALBERT_API_KEY (ex. : ALBERT_API_KEY=sk-... node scripts/albert-check.mjs)');
    process.exit(2);
  }
  const base = { timeoutMs: Number(values.timeout) * 1000 };
  const opts = { ...base, apiKey };
  const report = [];
  const line = (ok, label, detail) => {
    report.push(ok);
    console.log(`${ok ? 'OK  ' : 'ÉCHEC'} ${label}${detail ? ' : ' + detail : ''}`);
  };

  // 1. Modèles
  let models = [];
  try {
    models = chatModels(await listModels(opts));
    line(models.length > 0, 'GET /models avec la clé', `${models.length} modèle(s) de chat : ${models.join(', ')}`);
  } catch (e) {
    line(false, 'GET /models avec la clé', e.message);
    process.exit(1);
  }

  // 2. Sans clé, clé fausse
  for (const r of [await expectAuthError('Sans clé → refus', undefined, base), await expectAuthError('Clé fausse → refus', 'sk-fennec-cle-fausse', base)]) {
    line(r.ok, r.label, r.detail);
  }

  if (values.compare) return compareModels(models, opts, Number(values.runs || 5));

  // 3. Un appel json_schema
  const model = values.model || process.env.ALBERT_MODEL || models.filter(isCandidate)[0];
  console.log(`\nModèle testé : ${model}`);
  const first = await oneRun(model, opts);
  line(first.ok, 'POST /chat/completions avec json_schema', first.ok ? `${first.ms} ms` : `${first.kind} : ${first.detail}`);
  if (first.parsed) console.log(JSON.stringify(first.parsed, null, 2));

  // 4. Répétition
  const n = Number(values.runs || 20);
  console.log(`\n${n} appels à la suite…`);
  const runs = [];
  for (let i = 0; i < n; i++) {
    const r = await oneRun(model, opts);
    runs.push(r);
    process.stdout.write(r.ok ? '.' : r.kind[0]);
  }
  const s = stats(runs);
  console.log(`\nJSON valides : ${s.valid}/${s.total} · médiane ${s.medianMs} ms · 90e centile ${s.p90Ms} ms`);
  if (Object.keys(s.failures).length) console.log('Échecs par type :', s.failures);
  line(s.valid === s.total, 'Taux de JSON valide', `${Math.round((100 * s.valid) / s.total)} %`);

  process.exit(report.every(Boolean) ? 0 : 1);
}

// Point d'entrée : pathToFileURL gère aussi les chemins Windows (C:\...).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
