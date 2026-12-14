# Miamzy API

API REST de livraison de repas, construite **contract-first** : le contrat OpenAPI est écrit avant le code, et le code est validé contre lui.

Projet pédagogique : TP web services, M2 Full Stack (Ynov).

## Démarrage rapide

Prérequis : [Bun](https://bun.sh) 1.2 ou plus, [Docker](https://docs.docker.com/get-docker/), Node.js (la CLI Prisma), `curl` et `jq`.

```bash
bun install --frozen-lockfile
bun run setup:env    # crée .env avec vos propres secrets ; base déjà là : voir « Secrets »
bun run db:up        # PostgreSQL 18 (Docker)
bun run db:migrate
bun run db:seed      # vide les tables, puis 20 restaurants et 5 000 commandes
bun run api          # http://localhost:3000
```

```bash
curl -s "http://localhost:3000/v1/orders?limit=2" | jq
```

## Secrets

Aucun secret n'est dans le dépôt ([`DECISIONS.md`](DECISIONS.md) D35 et D36). L'ancien mot de passe de développement de la base, encore lisible dans l'historique, est à changer sur tout poste qui l'utilise encore (procédure en D36). Les secrets vivent dans `.env`, ignoré par Git, et **chaque poste génère les siens** : rien n'est partagé entre les membres du groupe.

- `bun run setup:env` crée `.env` à partir de `.env.example` et tire au hasard `DB_PASSWORD` (repris dans les deux URL de base), `DEMO_PASSWORD` et `JWT_SECRET` (64 caractères hexadécimaux). Aucune valeur n'est affichée.
- Il refuse d'écraser un `.env` existant (code de sortie 1) : la base déjà créée garde le mot de passe de sa création. Pour changer un secret, suivre la procédure de D36.
- **Vous avez déjà une base** (nouveau worktree ou nouveau clone, alors que le serveur PostgreSQL du port 5434 tourne déjà) : un mot de passe tiré au hasard serait refusé par ce serveur. Reprenez celui d'un `.env` existant, sans l'afficher : `bun run setup:env --db-password-from ../miamzy/.env` (chemin relatif à la racine du dépôt), puis `bun run db:migrate`, sans `db:up`. Seul `DB_PASSWORD` est repris ; `JWT_SECRET` et `DEMO_PASSWORD` sont tirés au hasard.
- Le mot de passe des comptes de démo (`client1@miamzy.test`, `admin@miamzy.test`…) est votre `DEMO_PASSWORD`, à lire dans votre `.env`.
- Sans `.env`, rien ne démarre : `docker compose` exige `DB_PASSWORD`, l'API exige une `JWT_SECRET` de 32 caractères au moins, le seed exige `DEMO_PASSWORD`.

## Routes

| Route | Rôle |
|---|---|
| `GET /v1/orders` | lister (curseur, 20 par défaut, 100 au maximum) |
| `GET /v1/orders/{id}` | voir une commande |
| `POST /v1/orders` | créer (code promo optionnel) |
| `POST /v1/orders/{id}/payments` | payer, rejouable (en-tête `Idempotency-Key` obligatoire) |
| `GET /v1/users/{id}` | profil public |

Paramètres, erreurs et exemples : [`contracts/openapi.yaml`](contracts/openapi.yaml). Toutes les erreurs ont la même forme (`error.code`, `error.message`, `error.details`).

## Tests

```bash
bun run test                       # 44 tests, environ 1 s
bun run lint && bun run typecheck
```

La base `miamzy_test` est créée toute seule. Les tests vident les tables : ils refusent de tourner sur une base qui ne finit pas par `_test`.

La même vérification tourne en intégration continue (`.github/workflows/ci.yml`) sur chaque pull request et sur chaque push vers `main`, avec un contrôle en plus : `api.d.ts` doit être à jour avec le contrat. En local : `bun run gen:types && git diff --exit-code -- apps/api/src/api.d.ts`.

## Documentation

| Document | Contenu |
|---|---|
| [`contracts/openapi.yaml`](contracts/openapi.yaml) | le contrat de l'API |
| [`DECISIONS.md`](DECISIONS.md) | chaque choix, ses alternatives et ses limites |
| [`preuves/`](preuves) | preuves rejouables, par étape du TP (sortie texte et image) |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | flux de travail et conventions |
| [`CONTRIBUTING-AGENT.md`](CONTRIBUTING-AGENT.md) | consignes pour les agents |

## Limites connues

- Pas d'authentification (bloc 2) : les listes et les profils sont lisibles par quiconque connaît l'URL.
- La limitation de débit est en mémoire d'un seul serveur.
- Le paiement est simulé.

## Dépannage

- `port is already allocated` : le port 5434 est pris. Changer le mapping dans `docker-compose.yml` et les URL de `.env`.
- `429` pendant un script de `preuves/` : relancer l'API avec `RATE_LIMIT_CAPACITY=100000`.

## Licence

Projet pédagogique, aucune licence définie.
