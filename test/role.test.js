import { test } from 'node:test';
import assert from 'node:assert/strict';
import { roleFromError, probeRole, PROBE_ACTION } from '../public/js/role.js';

test('roleFromError reconnaît les messages de Grist', () => {
  assert.equal(roleFromError(new Error('ACLRule 1 refers to an invalid ACLResource 2147483000')), 'owner');
  assert.equal(roleFromError(new Error('Only owners can modify access rules')), 'editor');
  assert.equal(roleFromError(new Error('No write access')), 'viewer');
  assert.equal(roleFromError(new Error('Access not granted')), 'no-access');
  assert.equal(roleFromError(new Error('quelque chose d\'autre')), 'unknown');
  assert.equal(roleFromError(undefined), 'unknown');
});

test('probeRole renvoie le rôle tiré du refus de Grist', async () => {
  const calls = [];
  const docApi = {
    applyUserActions: async actions => {
      calls.push(actions);
      throw new Error('Only owners can modify access rules');
    },
  };
  assert.equal(await probeRole(docApi), 'editor');
  assert.deepEqual(calls, [[PROBE_ACTION]]);
});

test('probeRole renvoie unknown si Grist accepte (ne devrait pas arriver)', async () => {
  assert.equal(await probeRole({ applyUserActions: async () => ({}) }), 'unknown');
});

test('la sonde vise une ressource inexistante et ne touche qu\'à _grist_ACLRules', () => {
  assert.equal(PROBE_ACTION[1], '_grist_ACLRules');
  assert.ok(PROBE_ACTION[3].resource[0] > 1e9);
});
