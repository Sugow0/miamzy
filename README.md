# Miamzy API

API REST de livraison de repas, construite **contract-first** : le contrat OpenAPI est écrit avant le code, et le code est validé contre lui.

Projet pédagogique : TP web services, M2 Full Stack (Ynov). Bloc 1 : l'API ; bloc 2 : sa sécurisation (comptes, jetons, rôles, anti force brute, validation, secrets, jeton partenaire).

## Démarrage rapide

Prérequis : [Bun](https://bun.sh) 1.3, [Docker](https://docs.docker.com/get-docker/), Node.js (la CLI Prisma), `curl` et `jq`.

```bash
bun install --frozen-lockfile
bun run setup:env    # crée .env avec vos propres secrets ; base déjà là : voir « Secrets »
bun run db:up        # PostgreSQL 18 (Docker), port 5434
bun run db:migrate
bun run db:seed      # vide les tables, puis 20 restaurants, 5 000 commandes et les comptes de démo
bun run api          # http://localhost:3000
```

## Comptes de démo et connexion

Le seed crée quatre comptes, tous avec le mot de passe `DEMO_PASSWORD` de **votre** `.env` (aucun mot de passe commun n'est écrit dans le dépôt) :

| Compte | Rôle |
|---|---|
| `client1@miamzy.test`, `client2@miamzy.test` | client |
| `livreur@miamzy.test` | livreur (`courier`) |
| `admin@miamzy.test` | admin |

Toutes les routes, sauf l'inscription et la connexion, exigent un jeton. Se connecter, sans afficher le mot de passe :

```bash
TOKEN=$(jq -n --arg p "$(grep '^DEMO_PASSWORD=' .env | cut -d= -f2-)" \
  '{email: "client1@miamzy.test", password: $p}' \
  | curl -s -X POST http://localhost:3000/v1/tokens -H 'content-type: application/json' -d @- \
  | jq -r .accessToken)
curl -s "http://localhost:3000/v1/orders?limit=2" -H "authorization: Bearer $TOKEN" | jq
```

Le jeton dure 15 minutes (`JWT_TTL_SECONDS`). Cinq mauvais mots de passe de suite bloquent le compte un moment (429, en-tête `Retry-After`).

Un nouveau compte (toujours `client`) : `POST /v1/users` avec `email`, `password` (12 caractères au moins), `firstName`, `phone`.

### Jeton partenaire (lecture seule)

Une application partenaire lit les commandes d'un seul restaurant. Le jeton est émis par un script local, jamais par une route :

```bash
bun run partner:issue "Stats Resto" <restaurantId>   # affiche partnerId et le jeton, une seule fois
bun run partner:revoke <partnerId>                   # le jeton est refusé (401) dès la requête suivante
```

### Écran d'autorisation (bonus, D41 et D42)

Une application tierce lit les commandes d'un client **avec son accord**, sans jamais voir son mot de passe (OAuth 2 simplifié, flux « code d'autorisation »). L'application est enregistrée par un script local :

```bash
bun run oauth:register "Mon appli" http://localhost:4000/retour   # affiche client_id et client_secret, une seule fois
```

1. L'application envoie le client sur `GET /v1/oauth/authorize?client_id=…&redirect_uri=…&state=…&scope=orders:read` : page « Mon appli souhaite lire vos commandes », avec e-mail, mot de passe, **Refuser** / **Autoriser**.
2. Refuser renvoie vers `redirect_uri?error=access_denied&state=…` ; Autoriser vers `redirect_uri?code=…&state=…` (code à usage unique, 60 s).
3. L'application échange le code contre un jeton d'une heure : `POST /v1/oauth/token` (formulaire, avec son `client_secret`).
4. Ce jeton ne lit que les commandes de ce client : `GET /v1/users/{id}/orders`. Tout le reste : 403.
5. Le client liste ses accords (`GET /v1/users/{id}/grants`) et en retire un (`DELETE /v1/users/{id}/grants/{grantId}`) : le jeton est refusé (401 `TOKEN_REVOKED`) dès la requête suivante.

- **Un accord par application** : autoriser deux fois la même application réutilise l'accord actif ; un seul retrait coupe tous ses jetons.
- L'échange accepte aussi `Authorization: Basic base64(client_id:client_secret)` (valeurs encodées pour une URL avant le base64), à la place des deux champs du formulaire, jamais les deux.
- `bun run oauth:revoke <client_id>` désactive une application : sa page, son échange de code et tous ses jetons sont refusés dès la requête suivante.

## Routes

| Route | Ouverte à |
|---|---|
| `POST /v1/users` | tous (inscription) |
| `POST /v1/tokens` | tous (connexion) |
| `GET /v1/orders` | client (les siennes), livreur (les siennes), admin |
| `POST /v1/orders` | client |
| `GET /v1/orders/{id}` | client et livreur (les leurs), admin |
| `PATCH /v1/orders/{id}` | livreur (ses livraisons) |
| `POST /v1/orders/{id}/payments` | client (rejouable, en-tête `Idempotency-Key` obligatoire) |
| `GET /v1/admin/orders` | admin |
| `GET /v1/restaurants?q=` | client, livreur, admin |
| `GET /v1/users/{id}`, `PATCH /v1/users/{id}` | soi-même seulement |
| `GET /v1/restaurants/{id}/orders` | partenaire de ce restaurant |
| `GET`, `POST /v1/oauth/authorize` | tous (page d'autorisation) |
| `POST /v1/oauth/token` | application enregistrée (`client_secret`) |
| `GET /v1/users/{id}/orders` | application autorisée par ce client |
| `GET /v1/users/{id}/grants`, `DELETE /v1/users/{id}/grants/{grantId}` | le client lui-même |

Paramètres, erreurs et exemples : [`contracts/openapi.yaml`](contracts/openapi.yaml). Une route oubliée dans le contrat est refusée, pas ouverte. Toutes les erreurs ont la même forme (`error.code`, `error.message`, `error.details`).

## Tests

```bash
bun run test                       # tous les tests (bloc 1 et bloc 2), quelques secondes
bun run lint && bun run typecheck
```

Une seule commande lance tout. La base `miamzy_test` est créée et migrée toute seule. Les tests vident les tables : ils refusent de tourner sur une base qui ne finit pas par `_test`. Ils n'utilisent ni les comptes de démo ni la clé de `.env` : chaque test crée ses comptes dans la base de test et signe ses jetons avec une clé propre aux tests ([`apps/api/test/helpers.ts`](apps/api/test/helpers.ts)).

Les tests de sécurité sont regroupés dans [`apps/api/test/attacks.test.ts`](apps/api/test/attacks.test.ts) : une attaque par règle (jeton forgé, id d'un autre dans l'URL, route admin, mots de passe en série, champ `role` envoyé, injection SQL, clé trouvée dans le dépôt, jeton partenaire). Chacune vérifie le code d'erreur **et** que la base n'a pas bougé (empreinte de toutes les tables, avant et après). Le détail est dans [`DECISIONS.md`](DECISIONS.md), D40.

```bash
bun run test -- test/attacks.test.ts   # seulement les attaques
```

La même vérification tourne en intégration continue (`.github/workflows/ci.yml`) sur chaque pull request et sur chaque push vers `main`, avec un contrôle en plus : `api.d.ts` doit être à jour avec le contrat. En local : `bun run gen:types && git diff --exit-code -- apps/api/src/api.d.ts`.

## Secrets

Aucun secret n'est dans le dépôt ([`DECISIONS.md`](DECISIONS.md) D35 et D36). L'ancien mot de passe de développement de la base, encore lisible dans l'historique, est à changer sur tout poste qui l'utilise encore (procédure en D36). Les secrets vivent dans `.env`, ignoré par Git, et **chaque poste génère les siens** : rien n'est partagé entre les membres du groupe.

- `bun run setup:env` crée `.env` à partir de `.env.example` et tire au hasard `DB_PASSWORD` (repris dans les deux URL de base), `DEMO_PASSWORD` et `JWT_SECRET` (64 caractères hexadécimaux). Aucune valeur n'est affichée.
- Il refuse d'écraser un `.env` existant (code de sortie 1) : la base déjà créée garde le mot de passe de sa création. Pour changer un secret, suivre la procédure de D36.
- **Vous avez déjà une base** (nouveau worktree ou nouveau clone, alors que le serveur PostgreSQL du port 5434 tourne déjà) : un mot de passe tiré au hasard serait refusé par ce serveur. Reprenez celui d'un `.env` existant, sans l'afficher : `bun run setup:env --db-password-from ../miamzy/.env` (chemin relatif à la racine du dépôt), puis `bun run db:migrate`, sans `db:up`. Seul `DB_PASSWORD` est repris ; `JWT_SECRET` et `DEMO_PASSWORD` sont tirés au hasard.
- Sans `.env`, rien ne démarre : `docker compose` exige `DB_PASSWORD`, l'API exige une `JWT_SECRET` de 32 caractères au moins, le seed exige `DEMO_PASSWORD`.

## Documentation

| Document | Contenu |
|---|---|
| [`contracts/openapi.yaml`](contracts/openapi.yaml) | le contrat de l'API |
| [`DECISIONS.md`](DECISIONS.md) | chaque choix, ses alternatives et ses limites |
| [`preuves/`](preuves) | preuves rejouables, par étape du TP (sortie texte et image) |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | flux de travail et conventions |
| [`CONTRIBUTING-AGENT.md`](CONTRIBUTING-AGENT.md) | consignes pour les agents |

## Limites connues

- La limitation de débit et le compteur anti force brute sont en mémoire d'un seul serveur : ils repartent de zéro au redémarrage.
- Un jeton d'accès ne se révoque pas avant son expiration (15 minutes) ; seuls le jeton partenaire et le jeton d'une application autorisée sont révocables.
- Le paiement est simulé.

## Dépannage

- `port is already allocated` : le port 5434 est pris. Changer le mapping dans `docker-compose.yml` et les URL de `.env`.
- `429` pendant un script de `preuves/` : relancer l'API avec `RATE_LIMIT_CAPACITY=100000`.
- `28P01` (mot de passe refusé par PostgreSQL) : le `DB_PASSWORD` de `.env` n'est pas celui de la base (voir « Secrets »).

## Licence

Projet pédagogique, aucune licence définie.
