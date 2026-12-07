// Schéma JSON minimal utilisé pour vérifier qu'Albert respecte `response_format: json_schema`.
// Il ressemble au futur format des règles, en plus simple.
export const PROBE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['rules'],
  properties: {
    rules: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['table', 'columns', 'condition', 'permissions'],
        properties: {
          table: { type: 'string' },
          columns: { type: 'string' },
          condition: { type: 'string' },
          permissions: { type: 'string' },
        },
      },
    },
  },
};

export const PROBE_MESSAGES = [
  {
    role: 'system',
    content:
      "Tu traduis une demande en règles d'accès Grist. Réponds uniquement en JSON conforme au schéma. " +
      "permissions suit la syntaxe Grist (ex. '+R-CUD', 'all', 'none'). columns vaut '*' ou une liste de colonnes séparées par des virgules.",
  },
  {
    role: 'user',
    content:
      'Schéma : table Agents (colonnes Nom, Email, Salaire, Service). ' +
      'Demande : seuls les membres du groupe RH voient la colonne Salaire.',
  },
];

// Validation stricte de la réponse contre PROBE_SCHEMA. Renvoie la liste des problèmes (vide si valide).
export function validateProbe(value) {
  const problems = [];
  if (!value || typeof value !== 'object' || Array.isArray(value)) return ['la racine doit être un objet'];
  for (const k of Object.keys(value)) if (k !== 'rules') problems.push(`clé inattendue : ${k}`);
  if (!Array.isArray(value.rules)) return [...problems, 'rules doit être une liste'];
  const fields = ['table', 'columns', 'condition', 'permissions'];
  value.rules.forEach((r, i) => {
    if (!r || typeof r !== 'object' || Array.isArray(r)) return problems.push(`rules[${i}] doit être un objet`);
    for (const f of fields) if (typeof r[f] !== 'string') problems.push(`rules[${i}].${f} doit être un texte`);
    for (const k of Object.keys(r)) if (!fields.includes(k)) problems.push(`rules[${i}] : clé inattendue ${k}`);
  });
  return problems;
}
