// Détection du rôle de la personne, sans rien écrire.
// On demande à Grist d'ajouter une règle rattachée à une ressource qui n'existe pas. Grist refuse toujours,
// avant tout enregistrement, mais son message dépend du rôle de la personne.

export const PROBE_ACTION = [
  'BulkAddRecord',
  '_grist_ACLRules',
  [null],
  { resource: [2147483000], aclFormula: [''], permissionsText: ['+R'], rulePos: [1], memo: ['Fennec : sonde'] },
];

// 'owner' | 'editor' | 'viewer' | 'no-access' (accès complet non accordé au widget) | 'unknown'
export function roleFromError(error) {
  const text = String((error && error.message) || error || '');
  if (/invalid ACLResource/i.test(text)) return 'owner';
  if (/Only owners can modify access rules/i.test(text)) return 'editor';
  if (/No write access/i.test(text)) return 'viewer';
  if (/Access not granted|access level/i.test(text)) return 'no-access';
  return 'unknown';
}

export async function probeRole(docApi) {
  try {
    await docApi.applyUserActions([PROBE_ACTION], { desc: "Fennec : vérification du rôle (rien n'est écrit)" });
    // Ne devrait jamais arriver : la ressource visée n'existe pas.
    return 'unknown';
  } catch (e) {
    return roleFromError(e);
  }
}

export const ROLE_MESSAGES = {
  owner: { level: 'ok', text: 'Propriétaire : vous pouvez créer des règles.' },
  editor: { level: 'error', text: "Seuls les propriétaires du document peuvent modifier les règles d'accès." },
  viewer: { level: 'error', text: "Seuls les propriétaires du document peuvent modifier les règles d'accès." },
  'no-access': {
    level: 'warn',
    text: "Le widget a besoin de l'accès complet au document. Accordez-le dans le panneau de droite (Accès du widget).",
  },
  unknown: { level: 'error', text: "Impossible de déterminer votre rôle dans ce document." },
};
