import { probeRole, ROLE_MESSAGES } from './role.js';

const statusEl = document.getElementById('status');
const appEl = document.getElementById('app');

function showStatus(level, text) {
  statusEl.className = `status ${level}`;
  statusEl.textContent = text;
}

async function checkRole() {
  const role = await probeRole(grist.docApi);
  const msg = ROLE_MESSAGES[role] || ROLE_MESSAGES.unknown;
  showStatus(msg.level, msg.text);
  appEl.hidden = role !== 'owner';
}

// Quand on change l'accès du widget, Grist recharge l'iframe : une vérification au démarrage suffit.
grist.ready({ requiredAccess: 'full' });
checkRole();
