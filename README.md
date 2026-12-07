# Fennec : règles d'accès Grist par l'IA

Widget personnalisé Grist qui crée des règles d'accès à partir d'une demande en français, avec Albert (l'IA de l'État).
L'IA ne voit que le schéma du document (tables et colonnes), jamais les valeurs des cellules.

Un seul serveur Node sert les fichiers du widget et, à partir de l'étape 2, relaie les appels à Albert. Comme widget et proxy ont la même origine, il n'y a pas de CORS à gérer.

## État : étape 0 (socle)

- Le widget demande l'accès complet (`requiredAccess: 'full'`).
- Il vérifie le rôle de la personne sans rien écrire : il demande à Grist d'ajouter une règle liée à une ressource qui n'existe pas. Grist refuse toujours, et son message d'erreur indique le rôle.
- L'interface ne s'affiche que pour un propriétaire du document.

## Lancer en local

```sh
npm start          # http://localhost:3000
npm test
```

Aucune dépendance à installer (Node 20 ou plus).

## Déployer

Railway (tests) ou Scalingo : l'application est détectée comme Node et lancée avec `npm start` (voir `Procfile`). Le port vient de la variable `PORT`.

| Variable | Rôle | Défaut |
| --- | --- | --- |
| `FRAME_ANCESTORS` | Pages Grist autorisées à afficher le widget (séparées par des espaces) | `https://grist.numerique.gouv.fr` |
| `ALBERT_MODEL` | Modèle utilisé par défaut | `gpt-oss-120b` |
| `ALBERT_FALLBACK_MODEL` | Modèle essayé si le premier est saturé (503) | `gemma-4-31b-it` |

Aucune clé Albert n'est configurée sur le serveur : chaque utilisateur saisit la sienne dans le widget.

## Tester dans Grist (étape 0)

1. Dans un document de test, ajouter une vue « Widget personnalisé » avec l'URL `https://<app>.up.railway.app/`.
2. Accorder « Accès complet au document » au widget.
3. Propriétaire : message vert « Propriétaire : vous pouvez créer des règles ».
4. Partager le document à un autre compte en éditeur : message rouge, interface masquée.
5. Sans accès complet : message orange qui demande de l'accorder.
6. Vérifier dans les Règles d'accès du document qu'aucune règle n'a été ajoutée.

## Tester Albert depuis un poste (étape 1)

Hors navigateur, pour valider la clé, le modèle et le format JSON avant de toucher au widget.

macOS / Linux :

```sh
read -s ALBERT_API_KEY && export ALBERT_API_KEY   # la clé ne reste pas dans l'historique du terminal
node scripts/albert-check.mjs                     # options : --model ID, --runs 20, --timeout 60
```

Windows PowerShell :

```powershell
$env:ALBERT_API_KEY = [Net.NetworkCredential]::new('', (Read-Host -AsSecureString 'Clé Albert')).Password
node scripts/albert-check.mjs
```

Le script vérifie, sans jamais afficher la clé :

1. `GET /models` avec la clé : liste des modèles de chat (`text-generation`).
2. Sans clé, puis avec une clé fausse : refus 401 ou 403.
3. Un `POST /chat/completions` avec `response_format: json_schema` : la réponse doit respecter le schéma.
4. 20 appels à la suite : taux de JSON valide, temps médian et 90e centile, échecs par type (`b` = modèle saturé, `q` = quota, `t` = délai, `j` = JSON cassé, `s` = schéma non respecté).

Code de sortie 0 si tout est bon.

Choisir le modèle : `--model ID` ou la variable `ALBERT_MODEL`. Comparer tous les modèles de chat (5 appels chacun) : `node scripts/albert-check.mjs --compare`.

Si la réponse est vide, le message indique `finish_reason` et la présence d'un raisonnement : un modèle à raisonnement peut épuiser `max_tokens` avant de répondre.

## Connexion à Albert depuis le widget (étape 2)

Le widget appelle `api/albert/models` et `api/albert/chat/completions` sur son propre serveur, qui relaie vers Albert avec la clé saisie par l'utilisateur.

Protections du proxy : clé obligatoire, relayée mais jamais stockée ni journalisée ; appels d'une autre origine refusés ; pas d'en-tête CORS ; seuls ces deux chemins ; corps limité à 64 Ko ; champs filtrés et `max_tokens` plafonné à 4 000 ; 30 requêtes par minute et par IP ; délai de 90 s ; repli automatique sur `ALBERT_FALLBACK_MODEL` si le modèle est saturé.

Côté widget, la clé est gardée dans le navigateur (session, ou stockage local si « Se souvenir » est coché), jamais dans les options du widget, qui sont enregistrées dans le document.

### Tester dans Grist

1. Redéployer sur Railway, recharger le widget.
2. Saisir la clé, cliquer « Tester la connexion » : message vert avec le modèle et le temps de réponse.
3. Clé fausse : message rouge « Clé refusée ».
4. Choisir un autre modèle dans la liste, retester.
5. Fermer l'onglet puis rouvrir : la clé est oubliée, sauf si « Se souvenir » était coché.
6. Dans les outils de développement (onglet Réseau) : les appels partent vers le serveur Fennec, jamais directement vers Albert.
7. Dans les logs Railway : la clé n'apparaît pas.
