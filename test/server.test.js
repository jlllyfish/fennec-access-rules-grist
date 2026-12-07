import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp, resolvePublicPath } from '../server.js';

let server, base;
before(async () => {
  server = createApp();
  await new Promise(r => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test('sert la page du widget avec les en-têtes de sécurité', async () => {
  const res = await fetch(base + '/');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  const csp = res.headers.get('content-security-policy');
  assert.match(csp, /frame-ancestors https:\/\/grist\.numerique\.gouv\.fr/);
  assert.match(csp, /connect-src 'self'/);
  assert.equal(res.headers.get('x-frame-options'), null);
  assert.match(await res.text(), /grist-plugin-api\.js/);
});

test('sert les scripts en JavaScript', async () => {
  const res = await fetch(base + '/js/role.js');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/javascript/);
});

test('/healthz répond', async () => {
  const res = await fetch(base + '/healthz');
  assert.deepEqual(await res.json(), { ok: true });
});

test('refuse de sortir du dossier public', async () => {
  assert.equal(resolvePublicPath('/../server.js'), null);
  assert.equal(resolvePublicPath('/%2e%2e/server.js'), null);
  assert.equal(resolvePublicPath('/%00'), null);
  assert.equal(resolvePublicPath('/%E0%A4%A'), null);
  const res = await fetch(base + '/%2e%2e/package.json');
  assert.equal(res.status, 404);
});

test('404 sur un fichier absent, 405 sur un POST', async () => {
  assert.equal((await fetch(base + '/nope.js')).status, 404);
  assert.equal((await fetch(base + '/', { method: 'POST' })).status, 405);
});

test('FRAME_ANCESTORS est configurable', async () => {
  const s = createApp({ frameAncestors: 'https://docs.getgrist.com' });
  await new Promise(r => s.listen(0, r));
  const res = await fetch(`http://127.0.0.1:${s.address().port}/`);
  assert.match(res.headers.get('content-security-policy'), /frame-ancestors https:\/\/docs\.getgrist\.com/);
  s.close();
});
