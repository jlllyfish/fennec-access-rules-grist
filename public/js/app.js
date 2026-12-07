import { probeRole, ROLE_MESSAGES } from './role.js';
import { loadKey, saveKey, isRemembered, loadModel, saveModel, testConnection, callProxy, ERROR_HINTS } from './albert-client.js';

const $ = id => document.getElementById(id);

function showStatus(el, level, text) {
  el.hidden = false;
  el.className = `status ${level}`;
  el.textContent = text;
}

async function checkRole() {
  const role = await probeRole(grist.docApi);
  const msg = ROLE_MESSAGES[role] || ROLE_MESSAGES.unknown;
  showStatus($('status'), msg.level, msg.text);
  $('app').hidden = role !== 'owner';
  if (role === 'owner') initAlbert();
}

async function fillModels(key) {
  try {
    const { models, defaultModel } = await callProxy('/models', { key });
    const select = $('albert-model');
    select.replaceChildren(...models.map(m => new Option(m === defaultModel ? `${m} (par défaut)` : m, m)));
    select.value = loadModel() && models.includes(loadModel()) ? loadModel() : defaultModel;
  } catch {
    /* la liste reste vide ; le test de connexion dira pourquoi */
  }
}

function initAlbert() {
  const keyInput = $('albert-key');
  const result = $('albert-result');
  keyInput.value = loadKey();
  $('albert-remember').checked = isRemembered();
  if (keyInput.value) fillModels(keyInput.value);

  $('albert-model').addEventListener('change', e => saveModel(e.target.value));

  $('albert-form').addEventListener('submit', async e => {
    e.preventDefault();
    const key = keyInput.value.trim();
    saveKey(key, $('albert-remember').checked);
    const button = $('albert-test');
    button.disabled = true;
    showStatus(result, '', 'Test en cours…');
    try {
      const r = await testConnection({ key, model: $('albert-model').value });
      showStatus(result, 'ok', `Connexion OK : ${r.model}, réponse en ${(r.ms / 1000).toFixed(1)} s.`);
      if ($('albert-model').options.length <= 1) fillModels(key);
    } catch (err) {
      showStatus(result, 'error', `${err.message}${ERROR_HINTS[err.kind] ? ' ' + ERROR_HINTS[err.kind] : ''}`);
    } finally {
      button.disabled = false;
    }
  });

  $('albert-forget').addEventListener('click', () => {
    saveKey('', false);
    keyInput.value = '';
    $('albert-remember').checked = false;
    showStatus(result, '', 'Clé effacée de ce navigateur.');
  });
}

// Quand on change l'accès du widget, Grist recharge l'iframe : une vérification au démarrage suffit.
grist.ready({ requiredAccess: 'full' });
checkRole();
