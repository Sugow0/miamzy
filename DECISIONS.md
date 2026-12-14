# Journal de décisions

**Langage :** TypeScript 5.9 (runtime Bun 1.3) · **Framework :** Hono 4.13 · **Base :** PostgreSQL 18 (Docker)

## Synthèse par étape

Chaque ligne renvoie à l'entrée détaillée (chiffres, vérifications, limites) plus bas.

| Étape | Ce qu'on a décidé | Pourquoi | Ce qu'on a écarté | Détail |
|-------|-------------------|----------|-------------------|--------|
| 0. Choisir et décrire | Contrat OpenAPI 3.1 commité avant le code. Bun + Hono, PostgreSQL, SQL brut. UUIDv7 comme seul identifiant, montants en centimes avec devise ISO 4217, dates UTC en ISO 8601. | Le contrat pilote le code. `UNIQUE` + `ON CONFLICT` pour l'idempotence. UUIDv7 ordonné dans le temps et non énumérable. Centimes exacts. | SQLite, `@hono/zod-openapi` (code d'abord), `int` + `public_id`, `float` / `money` / `numeric`, décalage `+2` codé en dur. | [D0](#d0--stack-étape-0) à [D3](#d3--prisma-pour-le-schéma-et-les-migrations) |
| 1. Les cinq routes | 5 routes sous `/v1`, sans verbe dans l'URL. Validation dérivée du contrat (Ajv). Seed SQL : 20 restaurants, 5 000 commandes. Prix lus en base. | Le code ne peut pas dériver du contrat en silence. | Schémas recopiés dans le code, client Prisma pour les requêtes. | [D4](#d4--seed-étape-1), [D5](#d5--routes-de-létape-1--le-contrat-pilote-le-code) |
| 2. Erreurs | Une seule classe `ApiError`, une seule forme `{"error": {code, message, details}}`. 400 si illisible, 422 si refusé. Jamais de 500 pour une entrée client. | Un seul point de fabrication garantit la forme unique. | Erreurs écrites route par route. | [D6](#d6--erreurs-étape-2) |
| 3. Liste plafonnée | Curseur opaque, 20 par défaut, 100 au maximum, refus 400 au-delà. `LIMIT n + 1` au lieu de `COUNT(*)`. | Stable quand des commandes arrivent. La base ne lit que 21 lignes (`EXPLAIN ANALYZE`). | Numéro de page et `OFFSET`, troncature silencieuse. | [D7](#d7--pagination-étape-3) |
| 4. Paiement rejouable | Clé `Idempotency-Key` fournie par le client, stockée en `UNIQUE`, sans expiration. Rejeu = même réponse. Sans clé = 400. Autre clé sur une commande payée = 409. | Seule la contrainte `UNIQUE` résiste à deux requêtes simultanées. | Cache Redis de 24 h, clé générée par le serveur, « chercher puis insérer ». | [D8](#d8--paiement-rejouable-étape-4) |
| 5. Profil sans fuite | Liste blanche de colonnes (`id`, `firstName`, `createdAt`), `additionalProperties: false`, détecteur avec témoin positif. | Les données sensibles ne sont jamais lues en mémoire. | `SELECT *` puis retrait des champs, filtrage côté front. | [D9](#d9--profil-sans-fuite-étape-5) |
| 6. Compteur à l'entrée | Seau de 60 jetons, recharge 1 par seconde, par IP, avant toute route. 429 + `Retry-After`. Avec 3 serveurs : compteur partagé (Redis). | Protéger la base, pas seulement le quota : 61 lectures pour 61 requêtes acceptées sur 200. | Fenêtre fixe, contrôle après la base, limite divisée par le nombre de serveurs. | [D10](#d10--limitation-de-débit-étape-6) |
| 7. Évolution sans casse | Contrat 1.1.0 additif : `promoCode` optionnel, champs de remise présents seulement avec un code. Arrondi 0,5 vers le haut. | Aucune rupture pour les anciennes apps : 2 réponses refusées sur 102 par une app stricte, contre 102 sur 102 avant révision. | `v2`, renommer `totalCents`, champs de remise toujours présents (première version). | [D11](#d11--codes-promo-sans-casse-étape-7) |
| 8. Filet de sécurité | 44 tests lancés par `bun run test`, base `_test` gardée, garde-fou du contrat actif. 4 sabotages volontaires. | Prouver que chaque test sait échouer, et vérifier lequel échoue. | Tests sur la base de développement, compter les rouges sans les lire. | [D12](#d12--filet-de-sécurité--les-tests-étape-8) |
| Rendu | Preuve texte rejouable et image par étape, preuve de l'étape 0. | Lisible en soutenance, le texte reste la source. | Captures d'écran faites à la main. | [D13](#d13--preuves-en-image-et-preuve-de-létape-0-rendu) |

## D0 – Stack (étape 0)

**Choix :** Bun + Hono, PostgreSQL 18 (Docker), SQL brut (`Bun.sql`), `bun test`.
**Méthode :** contract-first. `contracts/openapi.yaml` (3.1) est écrit et commité avant le code. Les types sont générés depuis lui, les requêtes et réponses sont validées contre ses schémas.
**Parce que :**

- Postgres : contrainte UNIQUE + ON CONFLICT pour l'idempotence des paiements sous concurrence ; index composites pour la pagination par curseur ; `generate_series` pour le seed.
- Bun : runtime TS sans build, test runner intégré, client Postgres intégré.
- Hono : routeur minimal, le 429 et l'idempotence sont écrits par nous.
  **Écartés :** SQLite (suffisant en volume, mais ne répond pas à la question multi-serveurs) ; `@hono/zod-openapi` (code-first, inverse notre méthode).
  **Risques assumés :** dépendance à Docker pour la démo ; validation contre le contrat câblée à la main.


## D1 – Conventions du contrat (étape 0)

### Identifiants

**Choix :** une seule colonne `id uuid PRIMARY KEY DEFAULT uuidv7()`, exposée telle quelle dans l'API.
**Parce que :**

- UUIDv7 (natif Postgres 18) est ordonné dans le temps : pas de fragmentation d'index comme UUIDv4, et il sert de clé de tri pour le curseur.
- Non énumérable : indispensable tant qu'il n'y a pas d'authentification.
- Un seul identifiant : aucun risque de fuite d'un ID interne (réponse, erreur, curseur).
  **Écarté :** `int` interne + `public_id` UUID. Le gain de performance est invisible à 5 000 lignes, il ajoute un index et une jointure par route, et l'int fuit facilement (curseur).

### Montants

**Choix :** entier en plus petite unité + devise ISO 4217, dans chaque table monétaire :
`total_cents integer NOT NULL CHECK (total_cents >= 0)`, `currency char(3) NOT NULL DEFAULT 'EUR' CHECK (currency ~ '^[A-Z]{3}$')`.
Dans l'API : `totalCents` (entier) et `currency` (`"EUR"`).
**Parce que :** exact (pas de flottant), pas de parsing de string (contrairement à `numeric`), la devise suit chaque montant.
**Écartés :** `float` (erreurs d'arrondi), type `money` (dépend de la locale du serveur, sans devise), `numeric(10,2)` (renvoyé en string par le driver).
**Limite assumée :** « cents » suppose 2 décimales. Faux pour JPY (0) ou BHD (3). Acceptable tant que Miamzy ne vend qu'en euros.
**À décider à l'étape 7 :** règle d'arrondi des remises en pourcentage (écrite dans le contrat, testée).

### Dates

**Choix :** l'API envoie et reçoit de l'UTC en ISO 8601 avec `Z` (`2026-12-10T12:00:00Z`). Postgres : `timestamptz`, jamais `timestamp`. Le front convertit avec la zone IANA `Europe/Paris`.
**Parce que :** UTC n'est pas un fuseau géographique et Paris n'a pas de décalage fixe (UTC+1 l'hiver, UTC+2 l'été). Un `+2` codé en dur affiche une heure fausse la moitié de l'année, dont le jour de la démo (10 décembre = UTC+1).

### Pagination

**Choix :** curseur opaque, `limit` (défaut 20, max 100), tri du plus récent au plus ancien (`ORDER BY id DESC`, `WHERE id < $curseur`).
**Parce que :** les commandes arrivent en continu : avec une page numérotée, une nouvelle commande décale les résultats (doublons ou trous). Le curseur est stable.
**Au-delà du maximum :** refus `400`, pas de troncature silencieuse. Un client qui demande 100 000 lignes doit savoir qu'il n'a pas tout reçu.
**Écarté :** pagination par numéro de page (instable, et `OFFSET` relit les lignes sautées).

### Erreurs

**Choix :** un seul format pour toutes les erreurs : `{"error": {"code": "ORDER_NOT_FOUND", "message": "…", "details": []}}`.

- `400` : requête illisible (JSON invalide, paramètre de requête invalide, en-tête manquant).
- `422` : JSON lisible mais règle métier ou validation violée (panier vide, quantité nulle).
- `404` : ressource inconnue. `409` : conflit d'état (commande déjà payée). `429` : limite dépassée, avec en-tête `Retry-After` (secondes).
  **Parce que :** le client programme contre `code` (stable), jamais contre `message` (lisible, modifiable).

### Routes

Pas de verbe dans les URLs, tout sous `/v1` (la version est dans l'URL : visible, testable au navigateur ; un en-tête de version est plus discret mais plus facile à oublier).
`GET /v1/orders` · `GET /v1/orders/{id}` · `POST /v1/orders` (le restaurant dans le corps) · `POST /v1/orders/{id}/payments` (en-tête `Idempotency-Key` obligatoire, choisi par le client) · `GET /v1/users/{id}`.
**Limite assumée :** sans authentification, `GET /v1/orders` est ouvert à tous (filtre `?userId=`). Le bloc 2 devra fermer ce trou.


## D2 – Biome pour le lint et le format
**Choix :** Biome 2.6.8 (épinglée, à la racine du monorepo) pour le lint et le formatage du TypeScript, du JSON et du YAML. Commandes : `bun run lint`, `bun run lint:fix`, `bun run format`.
**Parce que :**
- Un seul outil, une seule config (`biome.json`), à la place du couple ESLint + Prettier. Moins de dépendances à expliquer à la démo.
- Il lit le YAML : il a détecté un `:` non protégé qui rendait `contracts/openapi.yaml` invalide.
- Indentation à 2 espaces pour rester cohérent avec les `package.json` que Bun réécrit (sinon chaque `bun add` crée une dérive de style).
**Limites assumées :**
- Biome contrôle la syntaxe et le style du YAML, pas la validité OpenAPI (`$ref` cassées, champs requis manquants). Un vrai linter OpenAPI (Redocly ou Spectral) reste à ajouter, en version épinglée.
- Les fichiers `.md` sont exclus : le formateur Markdown réécrivait ce journal en cassant la structure des listes.
**Écarté :** ESLint + Prettier (deux outils, deux configs, plus lent).


## D3 – Prisma pour le schéma et les migrations
**Choix :** Prisma 7.10.1 (CLI seulement, épinglée) gère `apps/api/prisma/schema.prisma` et les migrations. Les requêtes de l'API restent en SQL brut (`Bun.sql`) : le client Prisma n'est ni installé ni généré.
**Parce que :**
- Une source de vérité du schéma, versionnée, et des migrations rejouables (`migrate deploy`) sur n'importe quelle machine, y compris celle de la démo.
- On garde la maîtrise du SQL de l'idempotence (`ON CONFLICT`) et de la pagination, que l'étape 3 demande de copier dans le journal.
**Contournements :**
- `uuidv7()` n'est pas natif Prisma : `@default(dbgenerated("uuidv7()"))`, le défaut est côté base (le seed en SQL en profite).
- Les `CHECK` (montants positifs, devise `^[A-Z]{3}$`, quantité 1 à 99) ne sont pas exprimables dans `schema.prisma` : ils sont ajoutés à la main à la fin de la migration `init`, avant son application. `bun run db:drift` confirme l'absence de dérive.
- Unicité du paiement par commande (`payments.order_id`) déclarée dans le schéma (`@unique`), donc 1 commande = au plus 1 paiement, même sous concurrence.
**Règles :** ne jamais modifier une migration déjà appliquée (checksum) ; `migrate dev` uniquement en local (il peut réinitialiser la base), `migrate deploy` partout ailleurs.
**Version :** `latest` sur npm pointe sur un RC (8.0.0-rc.34) ; on reste sur la dernière stable (7.10.1).
**Écarté :** Prisma Client pour les requêtes (masque le SQL demandé par l'étape 3), `drizzle-kit` (non demandé).
**Infra :** le port local de Postgres est 5434 (5433 est pris par un autre projet).


## D4 – Seed (étape 1)
**Choix :** `apps/api/db/seed.sql` (SQL pur, `generate_series`) lancé par `bun run db:seed` (`db/seed.ts`). Résultat : 20 restaurants, 160 plats, 200 utilisateurs, 5 000 commandes, 12 500 lignes, 3 000 paiements (60 % des commandes sont payées).
**Parce que :**
- Le SQL reste lisible et le seed est rejouable : il vide les tables puis réinsère.
- Les `id` sont des UUIDv7 décalés jusqu'à `created_at` (`uuidv7(created_at - now())`) : l'ordre des id suit l'ordre chronologique, donc le curseur `id DESC` de l'étape 3 est cohérent avec les dates. Vérifié : 0 inversion sur 5 000 commandes.
- Les affectations (client, restaurant, plats) sont déterministes (arithmétique modulo, pas de `random()`), donc deux exécutions donnent la même répartition. Seules les dates dépendent de l'heure.
**Garde-fou :** le script refuse de tourner si l'hôte de `DATABASE_URL` n'est pas `localhost` ou `127.0.0.1`, puisqu'il vide les tables.
**Contrôles faits :** 0 total de commande différent de la somme des lignes, 0 commande sans ligne, 0 commande payée sans paiement.
**Limite assumée :** chaque utilisateur a exactement 25 commandes. Une répartition réaliste (quelques gros clients) serait plus utile pour tester la pagination par utilisateur.


## D5 – Routes de l'étape 1 : le contrat pilote le code
**Choix :** `contracts/openapi.yaml` est lu au démarrage (`src/contract.ts`). Les validateurs de paramètres, de corps et de réponses (Ajv, JSON Schema 2020-12) en sont dérivés : aucun schéma n'est recopié dans le code. Les types TypeScript viennent de `openapi-typescript` (`bun run gen:types`, fichier `src/api.d.ts` commité). Chaque handler est lié à un `operationId` du contrat.
**Parce que :** si le contrat change, le code ne compile plus ou la validation échoue. Il ne peut pas dériver en silence.
**Garde-fou :** `VALIDATE_RESPONSES=true` compare chaque réponse au contrat et la transforme en 500 `CONTRACT_VIOLATION` en cas d'écart (dev et tests). Les 5xx ne sont pas déclarés dans le contrat, donc non contrôlés.
**Règles de comportement ajoutées au contrat (POST /v1/orders) :** prix lus en base ; plat inconnu = 404, plat d'un autre restaurant ou en double = 422.
**Dépendances épinglées :** hono 4.13.19, ajv 8.20.0, ajv-formats 3.0.1, yaml 2.9.1, openapi-typescript 7.13.0.
**TypeScript 5.9.3, pas 7.0.2 :** `openapi-typescript` utilise l'API du compilateur (`ts.factory`) que TypeScript 7 (version native) n'expose plus. Son pair déclaré est `^5.x`.
**Limites assumées :** les messages `issue` des erreurs de validation sont ceux d'Ajv (en anglais) ; la validation contre le contrat est du code maison (`contract.ts`) que le groupe doit pouvoir expliquer ; aucun test automatisé pour l'instant (étape 8).

## D6 – Erreurs (étape 2)
**Choix :** une seule classe `ApiError` (statut, code stable, message, détails) et deux gestionnaires globaux (`onError`, `notFound`) : aucune route ne fabrique elle-même un corps d'erreur. Les erreurs de validation passent toutes par `messages.ts`, qui traduit les erreurs Ajv en français (« doit être un nombre entier », « au moins 1 élément requis »).
**Parce que :** « un bloc d'erreur dupliqué = une fonction manquante ». Un seul point de fabrication garantit la forme unique, et un seul fichier à relire pour les messages.
**Distinction 400 / 422 (déjà dans D1, appliquée ici) :** 400 = on ne peut pas lire la requête (JSON cassé, corps vide, UUID invalide, paramètre hors bornes) ; 422 = lisible mais refusée (panier vide, mauvais type, champ inconnu).
**Jamais de 500 pour une entrée client :** JSON illisible et corps vide donnent 400. Les vraies erreurs serveur sont journalisées côté serveur et renvoyées avec un message générique (aucun détail interne au client).
**Vérifié :** 8 cas (404 commande, 422 panier vide, 400 JSON cassé, 400 corps vide, 422 mauvais type, 400 UUID invalide, 404 route inconnue, 404 plat inconnu) : `jq` contrôle que chaque corps a exactement les clés `error.code`, `error.details`, `error.message`.
**Limite assumée :** les 5xx ne sont pas déclarés dans le contrat (ni donc validés par `VALIDATE_RESPONSES`).

## D7 – Pagination (étape 3)
**Choix :**
- **Défaut 20, maximum 100.** Un écran mobile affiche une vingtaine de commandes ; 100 couvre un export raisonnable sans que une réponse dépasse quelques dizaines de ko.
- **Curseur, pas numéro de page.** Les commandes arrivent en continu : avec `?page=3`, une commande créée entre deux requêtes décale tout (doublons ou trous). Le curseur (« après cet id ») reste stable. Il est opaque pour le client (id encodé en base64url).
- **Au-delà du maximum : refus 400, pas de troncature silencieuse.** Un client qui demande 100 000 lignes doit savoir qu'il n'aura pas tout, sinon il croira avoir l'intégralité des données. La borne est dans le contrat (`maximum: 100`), donc c'est le validateur dérivé du contrat qui refuse : aucun `if` à maintenir dans le code.
- **La base lit peu, le code ne tranche pas.** `LIMIT limit + 1` : la ligne en trop dit s'il existe une page suivante, sans `COUNT(*)`.

**Requêtes exécutées (copiées du code, `src/routes/orders.ts`) :**
```sql
-- page (les deux filtres sont optionnels)
SELECT id, user_id, restaurant_id, status, total_cents, currency, created_at
FROM orders
WHERE true
  AND id < $cursor            -- si un curseur est fourni
  AND user_id = $userId       -- si ?userId= est fourni
ORDER BY id DESC
LIMIT $limit + 1;

-- lignes de toutes les commandes de la page, en UNE requête (pas de N+1)
SELECT order_id, dish_id, name, quantity, unit_price_cents
FROM order_items
WHERE order_id IN ($id1, …, $idN)
ORDER BY id;
```
**Pourquoi `ORDER BY id` suffit :** `id` est un UUIDv7, donc l'ordre des id est l'ordre chronologique : `ORDER BY id DESC` = « le plus récent d'abord », et la clé primaire sert d'index de tri. Aucun index supplémentaire n'est nécessaire pour la liste générale.

**Preuve que la base lit seulement la page** (`preuves/etape-3/explain.txt`, `EXPLAIN ANALYZE`, table de 5 004 commandes) :
| Requête | Lignes lues |
|---|---|
| page par défaut (`LIMIT 21`) | 21 (Index Scan Backward sur `orders_pkey`) |
| page maximale (`LIMIT 101`) | 101 |
| page suivante (`id < curseur`) | 21 |
| lignes de commande de 20 commandes | 1 requête, 44 lignes |

**Vérifié :** sans paramètre = 20 lignes ; `limit=100` = 100 ; `limit=100000` et `limit=0` = 400 ; curseur invalide = 400 ; parcours complet en 51 pages de 100 = 5 004 commandes, 5 004 ids distincts.

**Limites assumées (non masquées) :**
- Filtre `?userId=` : avec 25 commandes par utilisateur, le planificateur lit les 25 puis trie, ce qui est le bon choix à cette taille. Avec 20 000 commandes pour un seul utilisateur (transaction annulée), il lit 21 lignes. **Ce test est favorable** : les commandes ajoutées sont les plus récentes, donc elles sont en tête de l'index. Un gros client dont les commandes sont dispersées dans le temps n'est pas couvert par cette preuve.
- Le curseur est un id seul : il n'est pas signé. Un client peut en fabriquer un valide, ce qui est sans conséquence (il ne fait que choisir un point de départ) mais il n'authentifie rien.
- `GET /v1/orders` est toujours ouvert à tous tant qu'il n'y a pas d'authentification (bloc 2).

**Code de cette étape :** aucun changement. La pagination avait été écrite avec les routes de l'étape 1, puisque le contrat la définit. Cette PR apporte la décision justifiée et les preuves.

## D8 – Paiement rejouable (étape 4)
**Les quatre questions du TP :**
- **Qui fabrique la clé ?** Le **client**, dans l'en-tête `Idempotency-Key`. Seul le client sait que « ce second envoi est le même paiement » : une clé générée par le serveur arriverait trop tard (c'est justement quand la réponse est perdue que le client réessaie).
- **Où et combien de temps ?** Dans la table `payments` (`idempotency_key`, contrainte `UNIQUE`), **sans expiration** : la ligne de paiement existe de toute façon, et une clé qui expirerait rouvrirait la porte au double débit. Coût : l'index grossit avec les paiements. Alternative écartée : un cache à durée de vie (Redis, 24 h), qui perd la protection passé le délai et ajoute une infrastructure.
- **Que renvoie le second envoi ?** **La même réponse** (même `201`, même corps), pas une erreur : pour le client, un rejeu réussi et le premier succès sont indiscernables, il n'a rien de spécial à gérer.
- **Sans clé ?** Refus `400 MISSING_HEADER` : « L'en-tête Idempotency-Key est obligatoire pour cette requête. » On n'accepte pas un paiement non protégé « par défaut ».

**Mécanisme :** dans une transaction, `SELECT … FOR UPDATE` sur la commande (deux requêtes sur la même commande passent l'une après l'autre), puis `INSERT … ON CONFLICT DO NOTHING RETURNING *`. La contrainte `UNIQUE` fait foi, pas un « chercher puis insérer » : c'est la seule version correcte quand deux requêtes arrivent en même temps. Si rien n'est inséré, on relit : clé connue pour cette commande = rejeu ; clé connue pour une autre = `409 IDEMPOTENCY_KEY_REUSED` ; sinon la commande est déjà payée avec une autre clé = `409 ORDER_ALREADY_PAID`.

**Écart d'interprétation à connaître :** le TP dit « une clé différente crée un nouveau paiement ». Ici, une clé différente crée un nouveau paiement **pour une autre commande** ; pour une commande déjà payée, elle est refusée en 409. Raison : une commande ne se paie qu'une fois (`payments.order_id` est `UNIQUE`), et accepter une seconde clé sur la même commande, c'est exactement le double débit du cas 4 du TP (trois fois 20 €). À valider avec l'enseignant si la démo attend le contraire.

**Vérifié** (`preuves/etape-4/captures.txt`, rejouable) :
- même clé × 3 en séquence : 3 × `201`, empreinte du corps identique, 1 ligne dans `payments` ;
- même clé × 5 **en parallèle** : 5 × `201`, corps identiques, 1 ligne ;
- 5 clés différentes en parallèle sur une commande : 1 × `201` et 4 × `409`, 1 ligne ;
- clé réutilisée sur une autre commande : `409` ; sans clé : `400`, 0 ligne.

**Changement de code :** nouveau code d'erreur `MISSING_HEADER` (message dédié quand un en-tête obligatoire manque, pour tout le contrat, pas seulement ici). Le reste du mécanisme vient de l'étape 1.

**Limites assumées :**
- Aucune comparaison du corps au rejeu : aujourd'hui un seul moyen de paiement existe (`card`), donc le même envoi ne peut pas différer. Dès qu'il y en aura plusieurs, une clé rejouée avec un autre corps devra être refusée en 422.
- Le paiement est simulé (aucun prestataire) : l'idempotence protège l'écriture en base, pas un vrai débit chez un tiers, qui exigerait sa propre clé d'idempotence côté prestataire.

## D9 – Profil sans fuite (étape 5)
**Choix :** le profil expose `id`, `firstName`, `createdAt`. Jamais `email`, `phone` ni `password_hash`, **par aucune route**. Aucune route ne renvoie un objet utilisateur complet : les commandes ne portent que `userId`.
**Pourquoi trois barrières indépendantes (une fuite exige qu'elles cèdent toutes) :**
1. **La requête** : liste blanche de colonnes (`SELECT id, first_name, created_at`). Les données sensibles ne sont même pas lues en mémoire, donc impossibles à sérialiser par mégarde. Avec `SELECT *` suivi d'un « retrait » de champs, un champ ajouté demain à la table fuirait par défaut ; ici il reste caché par défaut.
2. **Le contrat** : le schéma `User` a `additionalProperties: false` et les mêmes trois champs. Avec `VALIDATE_RESPONSES=true`, une réponse qui porterait un champ de plus devient une 500 `CONTRACT_VIOLATION`.
3. **Le détecteur** (`preuves/etape-5`) : il prend les vraies valeurs sensibles d'un utilisateur et les cherche dans toutes les réponses de l'API.
**Pourquoi `firstName` est exposé :** le front doit pouvoir afficher « Bonjour Chloé » ou le nom d'un livreur. C'est la donnée la moins sensible utile ; elle ne permet ni de contacter ni d'identifier la personne seule.
**Écarté :** filtrer côté front (« le front ne l'affiche pas ») : l'API reste lisible avec curl, la donnée a donc déjà fuité ; un champ `isPublic` par utilisateur (inutile pour l'instant).

**Vérifié** (`preuves/etape-5/captures.txt`, rejouable) :
- colonnes de la table : `id, first_name, email, phone, password_hash, created_at` ; clés de la réponse : `id, firstName, createdAt` ; jamais exposées : `email, passwordHash, phone` ;
- ~310 ko de réponses analysées (profil, listes de commandes ×7, détail, création, paiement) : **0** occurrence de l'e-mail, du téléphone et du hash réels de l'utilisateur ;
- **témoin positif** : le même détecteur trouve bien le prénom (exposé) : il n'est pas muet ;
- 0 clé interdite (`email`, `phone`, `password_hash`, `passwordHash`, `homeAddress`, `iban`) dans aucune réponse.

**Limites assumées :**
- `GET /v1/users/{id}` est ouvert à tous tant qu'il n'y a pas d'authentification (bloc 2) : n'importe qui peut lire le prénom de n'importe quel utilisateur dont il connaît l'UUID. L'UUIDv7 n'est pas énumérable, mais ce n'est pas un contrôle d'accès.
- Le détecteur ne cherche que les valeurs de **cet** utilisateur dans les routes appelées : il ne prouve pas l'absence de fuite sur un champ ajouté plus tard (c'est le rôle des barrières 1 et 2, et des tests de l'étape 8).
- Le mot de passe est un hash factice dans le seed : le hachage réel (argon2) viendra avec l'authentification.

**Code de cette étape :** aucun changement. Le profil et le contrat étaient déjà ainsi depuis l'étape 1 ; cette PR justifie le choix et le prouve.

## D10 – Limitation de débit (étape 6)
**Les quatre questions du TP :**
- **Compter par quoi ?** Par **IP du client**, faute d'authentification (bloc 2). Dès que les utilisateurs sont identifiés, la clé devra devenir « utilisateur ou clé d'API, l'IP en secours » : une IP partagée (une école de 800 élèves derrière une même adresse, cas 6 du TP) bloquerait des innocents en bloc. Pour l'instant la limite est assez large pour que ce cas ne se déclenche pas en usage normal, mais c'est une faiblesse réelle. `X-Forwarded-For` n'est lu que si `TRUST_PROXY=true` : sans cela, n'importe quel client écrirait l'en-tête de son choix et contournerait la limite. Même avec `TRUST_PROXY=true`, cela n'a de sens que derrière un proxy qui **écrase** l'en-tête.
- **Quelle limite ?** Seau de **60 jetons**, recharge **1 par seconde** (= 60 requêtes par minute soutenues, 60 d'un coup en rafale). Point de départ : un usage humain normal (ouvrir un écran = 3 à 5 requêtes, faire défiler = environ 1 requête toutes les 2 à 3 s) tourne autour de 20 à 30 par minute ; la limite fait 2 à 3 fois cela, assez pour ne jamais gêner un vrai client, assez basse pour arrêter un script qui boucle. **Limite de ce choix :** un client qui interroge exactement 1 fois par seconde (le partenaire du cas 6) reste juste sous le seuil. Baisser `RATE_LIMIT_REFILL_PER_SEC` le bloquerait, au risque de gêner les vrais clients : à régler avec des mesures réelles, pas sur une intuition.
- **Contrôler avant ou après la base ?** **Avant**, tout au début de la chaîne (`app.use` en premier). Un contrôle après la base protège le quota mais pas la base, qui est précisément la ressource à préserver. Vérifié : sur 200 requêtes, 61 acceptées et 139 refusées, la table `users` a été lue **61** fois (pas 200).
- **Et avec 3 serveurs ?** Le compteur actuel vit dans la mémoire d'**un seul processus**. Avec 3 serveurs derrière un répartiteur, chacun compte à part : un client obtient en pratique **3 fois** la limite, et le résultat dépend du serveur qui répond. Trois remèdes, du plus simple au plus juste : (1) **affinité par IP** au répartiteur (une IP va toujours au même serveur) : les compteurs redeviennent justes sans rien partager, mais la charge se répartit mal et un serveur qui tombe remet les compteurs à zéro ; (2) **limite divisée par N** : approximatif, faux dès qu'un serveur s'arrête ; (3) **un compteur partagé** (Redis, seau à jetons dans un script Lua atomique) : exact, au prix d'un aller-retour réseau par requête et d'un composant dont la panne impose de choisir entre laisser passer (on perd la protection) et refuser (on perd le service). **Recommandation : (3) en production.** **Non implémenté ici** : `consume(clé)` est le point d'insertion (il deviendrait asynchrone).

**Algorithme :** seau à jetons, pas fenêtre fixe. Une fenêtre fixe laisse passer le double de la limite à cheval sur deux fenêtres (60 requêtes à 11:59:59, 60 à 12:00:00). Le seau se recharge en continu : pas de frontière à exploiter. `Retry-After` = secondes avant le prochain jeton.

**Réponse refusée :** `429 RATE_LIMITED`, en-tête `Retry-After` (déjà déclaré dans le contrat), message qui dit combien attendre, même forme d'erreur que les autres.

**Mémoire :** au plus 100 000 clients suivis ; au-delà, le moins récemment vu est oublié. Faiblesse : un attaquant qui change d'adresse très souvent peut évincer un client limité, qui repart alors avec un seau plein.

**Vérifié** (`preuves/etape-6/captures.txt`, rejouable) : 200 requêtes d'affilée = 61 × `200` et 139 × `429` ; un second client reste servi pendant que le premier est limité ; après `Retry-After` le premier repasse ; les refusées ne touchent pas la base (+61 lectures pour 61 acceptées).

**Effet de bord pour la suite :** les scripts de preuve des étapes 1 à 5 enchaînent plus de 60 requêtes (par exemple le parcours des 51 pages). Pour les rejouer : `RATE_LIMIT_CAPACITY=100000`.

**Limite assumée :** pas d'en-têtes `RateLimit-Remaining` sur les réponses réussies (non déclarés dans le contrat). Le contrat n'a pas changé.

## D11 – Codes promo sans casse (étape 7)
**Contexte :** 40 000 applications installées, qu'on ne peut pas forcer à se mettre à jour. Le contrat passe en **1.1.0**.

**Ce qui est ajouté, et si ça casse :**
| Changement | Casse ? | Pourquoi |
|---|---|---|
| `POST /v1/orders` : champ **optionnel** `promoCode` | Non | Une ancienne app ne l'envoie pas : sa requête est acceptée comme avant. |
| Réponse `Order` : champs `discountCents` et `promoCode`, présents **seulement si un code a été appliqué** | Non | Une commande sans code est identique, octet pour octet, à celle de la 1.0.0. Une ancienne app n'envoie jamais de code : elle ne rencontre pas les nouveaux champs. **Risque résiduel, étroit :** une ancienne app à décodeur strict qui lirait la liste d'un utilisateur ayant passé une commande avec code depuis une app récente (elle ne casserait que sur ces commandes-là). |
| Nouvelle erreur `422 PROMO_CODE_INVALID` | Non | Elle n'apparaît que si le client envoie un code, donc seulement pour du code écrit après la 1.1.0. |
| `totalCents` | Non, **sens inchangé** | C'est toujours « le montant à payer ». Sans code promo : identique à avant. Avec : remise déduite. Un champ `totalCents` qui garderait le prix avant remise obligerait les anciennes apps à calculer la remise elles-mêmes. |

**Décision révisée avant la mise en ligne.** Première version : `discountCents` et `promoCode` toujours présents dans la réponse (valeurs `0` et `null` sans code). Le contrôle de compatibilité avec le contrat 1.0.0 (`apps/api/scripts/compat.ts`) a montré qu'une app **stricte** (qui refuse une clé inconnue) aurait refusé **102 réponses sur 102**, y compris les commandes sans code. Cela reposait sur une hypothèse invérifiable ici (« les apps ignorent les champs inconnus ») avec un effet maximal si elle était fausse : toutes les commandes illisibles pour 40 000 apps. D'où le choix actuel : champs présents seulement avec un code. **Coût :** le contrat a deux propriétés optionnelles, et un client doit tester leur présence (au lieu de lire `0` / `null`). Acceptable : mieux vaut un client récent un peu plus verbeux qu'une rupture pour les anciens.

**Ce qu'on n'a PAS fait (et pourquoi) :**
- **Pas de renommage ni de suppression** : `totalCents` n'est pas devenu `subtotalCents` + `totalCents`, ce qui aurait changé le sens d'un champ lu par 40 000 apps.
- **Pas de `v2`.** Une v2 n'est nécessaire que lorsqu'un champ existant change de sens, est supprimé ou devient obligatoire en entrée. Ici rien de tel. **`/v1` continue de fonctionner à l'identique** et n'est dépréciée à aucune date : elle est la version courante.
- **Aucun champ obligatoire côté requête** : `promoCode` est optionnel.

**Règles métier :**
- Remise en pourcentage sur la somme des lignes. **Arrondi à l'entier le plus proche, 0,5 vers le haut** : `remise = floor((somme × pourcentage + 50) / 100)`. Exemple : 10 % de 4 505 centimes = 450,5 → **451**. Écrit dans le contrat et testé. Sans règle écrite, deux développeurs obtiendraient deux totaux différents.
- **Un code inconnu, désactivé ou expiré donne la même réponse** (`422 PROMO_CODE_INVALID`, même message) : distinguer « n'existe pas » de « expiré » permettrait de deviner quels codes existent. Contrepartie : un client honnête ne sait pas pourquoi son code est refusé ; le message l'invite à vérifier le code.
- `422` et pas `404` : le code promo n'est pas une ressource que le client adresse, c'est une donnée de sa requête qui est refusée.
- Une commande avec code est stockée avec son `promoCode` et sa `discountCents` : le prix payé ne bouge plus si le pourcentage du code change ensuite (même logique que `unitPriceCents`).

**Migration (« élargir, puis plus tard resserrer »)** : deux colonnes ajoutées à `orders` (`promo_code` nullable, `discount_cents` avec défaut 0) et une table `promo_codes`. Rien n'est modifié ni supprimé, donc l'ancien code et la nouvelle base cohabitent : on peut déployer la migration avant le code, ou revenir au code précédent sans toucher à la base.

**Ordre des commits de cette PR** (le contrat d'abord, comme à l'étape 0) : contrat 1.1.0 → migration et seed → code → preuves. Le commit du contrat laisse volontairement `tsc` en erreur (`toOrder` ne respecte plus le contrat) : c'est le contrat qui pilote le code.

**Note sur D7 :** la requête de la liste lit maintenant deux colonnes de plus (`promo_code`, `discount_cents`). Même forme, même plan (`LIMIT`, parcours de la clé primaire).

**Vérifié** (`preuves/etape-7/captures.txt`, rejouable) :
- même commande sans code : `totalCents` 1 680, **8 clés exactement, celles de la 1.0.0** ; avec `BIENVENUE10` : 1 512 = 1 680 − 168 de remise, avec `discountCents` et `promoCode` en plus ;
- requête de la 1.0.0 (sans `promoCode`) : acceptée, réponse sans champ de remise ;
- inconnu, expiré, désactivé : trois codes, **la même réponse au bit près** (même empreinte) ; `bienvenue10` en minuscules : refusé par le contrat (format) ;
- **compatibilité avec le contrat 1.0.0** sur 102 réponses (2 commandes créées + 100 de la liste) : app tolérante, **aucune rupture** ; app stricte, **2 refusées sur 102** (les deux commandes avec code), contre 102 sur 102 avant la révision ;
- arrondi : 4 505 × 10 % = 450,50 → **451** ; 4 504 × 10 % = 450,40 → 450 ; 1 × 50 % → 1 ; 1 × 49 % → 0 ;
- base : total = somme des lignes − remise pour toutes les commandes (0 écart) ; les 5 000+ commandes d'avant ont `promo_code` nul et `discount_cents` à 0.

**Limites assumées :**
- Aucune application mobile réelle n'a été testée : « app tolérante / stricte » sont deux modèles de décodeurs, pas les vraies apps. Avant de publier, faire valider par l'équipe mobile.
- Le risque résiduel (ancienne app stricte lisant une commande avec code) est étroit mais pas nul.
- `GET /v1/orders` n'a pas de filtre pour masquer les commandes avec code aux anciennes versions : sans authentification, l'API ne sait pas quelle version d'app l'appelle.
- Les codes promo n'ont pas d'API de gestion (création, désactivation) : ils sont insérés par seed ou en SQL. Hors des cinq besoins du TP.

## D12 – Filet de sécurité : les tests (étape 8)
**Quels tests, et ce que chacun vérifie au-delà du statut HTTP** (44 tests, 7 fichiers, `bun run test`, environ 1 s) :
| Fichier | Ce qui est vérifié |
|---|---|
| `payment` | même clé ×3 = 1 ligne en base et 3 corps identiques au caractère près ; ×5 en **parallèle** = 1 ligne ; autre clé sur commande payée = 409 et toujours 1 ligne ; 5 clés en parallèle = un seul 201 ; sans clé = 400 et **0 ligne** |
| `pagination` | défaut = 20 lignes sur 150 ; maximum = 100 ; 101, 100000, 0, -5, `abc` refusés **sans aucune donnée** ; 4 pages de 40, 150 ids distincts, ordre décroissant ; curseur stable quand 10 commandes arrivent entre deux pages |
| `profile` | clés **exactes** du profil ; e-mail, téléphone et hash introuvables dans 5 types de réponses, avec témoin positif (le prénom est bien trouvé) ; le garde-fou du contrat refuse un champ en trop |
| `errors` | 404 (commande, utilisateur, route) avec code stable ; 4 JSON illisibles = 400, jamais 500 ; champ en cause nommé (`items.0.quantity`) ; toutes les erreurs ont **exactement** la même forme |
| `rate-limit` | seau à jetons en horloge simulée (rafale, recharge, plafond, mémoire bornée) ; 429 + `Retry-After` numérique ; second client servi ; **0 appel à la base** pendant 20 refus ; en-tête forgé sans effet hors `TRUST_PROXY` |
| `promo` | sans code : **exactement les 8 clés de la 1.0.0** ; avec code : total, remise figée ; 3 codes invalides = même corps ; arrondi ; la base refuse une remise sans code |
| `orders` | prix lus en base, figés après coup ; relecture identique ; plat d'un autre restaurant refusé sans rien écrire |

**Base de test isolée et gardée.** Les tests vident les tables : `test/setup.ts` refuse de tourner si la base ne se termine pas par `_test`, si elle est identique à `DATABASE_URL`, ou si l'hôte n'est pas local. Elle est créée et migrée automatiquement (mêmes migrations que le développement).

**Le garde-fou du contrat reste actif pendant les tests** (`VALIDATE_RESPONSES=true`) : chaque réponse de chaque test est aussi comparée au contrat. Contrepartie vue lors du sabotage : il **masque** les assertions du test (une fuite devient une 500 avant d'atteindre le détecteur de secrets). D'où la variante `VALIDATE_RESPONSES=false` du sabotage 3b : sans le garde-fou, les tests de profil détectent la fuite seuls.

**Preuve de sabotage** (`preuves/etape-8/`, `saboter.sh`) : on retire une protection, un test doit virer au rouge, puis le fichier est restauré par git. Résultat : 44 verts ; sabotage 1 (rejeu de paiement non reconnu) = 2 rouges, les deux tests d'idempotence ; sabotage 2 (`maximum` 100 → 100 000) = 2 rouges, dont le test du plafond ; sabotage 3 (le profil renvoie l'e-mail) = 5 rouges, dont les 2 tests du profil ; sabotage 3b (même fuite, garde-fou coupé) = 2 rouges, les 2 tests du profil ; sabotage 4 (limiteur ouvert) = 8 rouges.

**Trois erreurs trouvées pendant cette étape (à ne pas retomber dedans) :**
1. **Un sabotage mal conçu aurait fait une fausse preuve.** Ma première version du sabotage « fuite » écrivait dans une propriété que le code ne lit jamais : aucune fuite réelle, et c'est un test de 404 sans rapport qui avait cassé (`row` indéfini). Seule la lecture de **quel test** échoue l'a révélé : un nombre de rouges ne suffit pas, il faut vérifier que ce sont les bons.
2. **`bun run test` à la racine n'exécutait rien** et rendait le code 0 (la syntaxe `bun --cwd` était invalide : Bun affichait son aide). Présent depuis l'étape 0. Corrigé avec `bun run --filter @miamzy/api`. Un script qui « réussit » sans rien faire est pire qu'un script qui échoue.
3. **Un test se bloquait sans message** : `expect(sql\`…\`).rejects` n'attend pas correctement une requête Bun SQL (objet « thenable » paresseux). Il faut l'envelopper dans une fonction `async`.

**Limites assumées :**
- ~~Pas d'intégration continue : les tests ne tournent que si quelqu'un les lance.~~ **Levée au bloc 2** (`.github/workflows/ci.yml`) : sur chaque pull request, quelle que soit sa base (les PR du bloc 2 sont empilées), et sur chaque push vers `main`, GitHub Actions rejoue `install --frozen-lockfile`, `lint`, `typecheck`, la régénération de `api.d.ts` (zéro différence exigée : le fichier généré suit le contrat) et `test`. Base PostgreSQL 18 jetable (même image que `docker-compose.yml`), détruite avec le job : son mot de passe n'est pas un secret. Actions épinglées par SHA de commit (un tag peut être déplacé en amont ; `checkout` v7.0.1, `setup-bun` v2.2.0, en commentaire), Bun 1.3.13 écrit dans le workflow (essayé : `packageManager` dans `package.json` fait refuser `bun` par `proto` sur un poste où il gère Bun ; écarté), runner `ubuntu-24.04`, jeton retiré de `.git/config` après le checkout (`persist-credentials: false`), permissions en lecture seule. Reste mobile : l'image `postgres:18` (version majeure fixée, mineure non), comme dans `docker-compose.yml`. Aucune variable du limiteur en CI : les tests construisent l'application avec `makeApp()`, qui fixe ses propres réglages. Sur une branche de PR, un nouveau push annule le run précédent ; sur `main`, chaque push a son propre groupe (le SHA du commit) : aucun run n'est annulé ni remplacé en file d'attente, donc chaque commit fusionné a son résultat. La base est déclarée prête par `pg_isready` en TCP, pas sur le socket Unix. Écarté : rejouer les preuves et `db:drift` en CI (plus long, et les preuves demandent la base seedée). Une CI verte ne remplace pas la lecture de la sortie en local.
- Les tests utilisent de petits jeux d'essai, pas le seed de 5 000 commandes : ils ne prouvent pas les performances (c'est le rôle de `preuves/etape-3/explain.txt`).
- Aucune couverture mesurée : 44 tests ne garantissent pas que tout est testé.
- Les tests de limitation de débit utilisent la route du profil comme cible : si cette route casse, ils cassent aussi (visible au sabotage 3).

## D13 – Preuves en image et preuve de l'étape 0 (rendu)
**Choix :** chaque étape a une image `preuves/etape-<n>/capture.png`, produite par `bash preuves/images.sh`. L'image rend avec [freeze](https://github.com/charmbracelet/freeze) le passage le plus parlant de `captures.txt` (pour l'étape 8 : les compteurs des tests verts et de chaque sabotage, avec les tests en échec). L'étape 0 a maintenant sa preuve texte (`preuves/etape-0/capturer.sh`) : le contrat est commité avant le code, versions 1.0.0 puis 1.1.0, migrations appliquées, aucune dérive du schéma, volume de la base.
**Parce que :**
- Une image se lit d'un coup d'œil dans une PR ou une soutenance ; le texte reste la source, cherchable et comparable avec `git diff`.
- L'image est rendue **depuis le texte commité**, pas depuis une nouvelle exécution : elle montre les mêmes identifiants et les mêmes chiffres. Une seconde exécution aurait produit d'autres UUID et deux preuves contradictoires.
**Outils :** `freeze` (outil Homebrew, pas une dépendance du projet) et `sips` (fourni avec macOS), qui ramène les images à 1 800 px de large : 3,8 Mo pour les neuf images au lieu de 12 Mo.
**Écarté :** captures d'écran faites à la main (non rejouables) ; captures du navigateur par Chrome sans interface (ne couvrent ni les tests ni le SQL).
**Limites assumées :**
- Une image n'apporte aucune preuve de plus que le texte : c'est une mise en forme. La preuve reste le script et sa sortie.
- `images.sh` ne tourne que sur macOS (`sips`) avec `freeze` installé.
- L'étape 0 n'affiche pas les heures des commits : la réécriture des messages de commit (étapes 1 à 8) a remplacé les heures d'origine. Seul l'ordre des commits est prouvé.
- La base de développement compte 5 003 commandes et non 5 000 : les scripts de preuve en créent.

**Révisé le même jour.** La première version choisissait pour chaque étape le passage qui nous semblait le plus parlant. La relecture de l'énoncé a montré que trois images ne montraient pas la preuve demandée : une seule route à l'étape 1 (« une capture de chaque route »), le cas des envois en parallèle à l'étape 4 (« les 3 réponses côte à côte et la table des paiements ») et d'autres sections à l'étape 7 (« avec et sans code promo »). Les passages suivent maintenant l'énoncé : 5 images pour l'étape 1 (`capture-1.png` à `capture-5.png`), 3 pour l'étape 2 (trois erreurs différentes), et une seule pour les autres étapes.

# Bloc 2 : sécuriser l'API

Le cadre du bloc 2 a été tranché par le groupe avant le code (questions posées par l'assistant, réponses du groupe) :

- **`/v1` conservé, tout privé par défaut.** Une route ouverte est une faille, pas un comportement à préserver pour les anciennes apps. Chaque route publique est déclarée comme telle, intentionnellement : une route oubliée reste fermée.
- **Contrat :** 1.2.0 pour l'inscription (additif), puis 2.0.0 quand le jeton devient obligatoire (rupture assumée, sans `/v2`).
- **Champs non prévus : refus 422** sur toutes les routes, y compris quand l'énoncé dit « ignoré ». Le contrat (`additionalProperties: false`) refuse déjà ; le client apprend son erreur au lieu de la voir avalée.
- **Preuves** dans `preuves/bloc2/etape-<n>/`, même méthode qu'au TP 1 (D13) : `capturer.sh`, `captures.txt`, image PNG.

## D14 – Rôles et droits (bloc 2, étape 1)
**Choix :** trois rôles en base, colonne `users.role` (type `user_role` : `client`, `courier`, `admin`), défaut `client`. Le tableau est écrit avant le code ; chaque case est mise en œuvre à l'étape indiquée.

| Action | Sans jeton | `client` | `courier` | `admin` | Étape |
|---|---|---|---|---|---|
| S'inscrire (`POST /v1/users`) | oui | non | non | non | 1 |
| Se connecter (`POST /v1/tokens`) | oui | oui | oui | oui | 2 |
| Chercher un restaurant (`GET /v1/restaurants`) | oui | oui | oui | oui | 8 |
| Créer une commande | non | pour lui seul | non | non | 2, 4 |
| Lister les commandes (`GET /v1/orders`) | non | les siennes | celles qu'il livre | les siennes (aucune) | 4 |
| Voir une commande | non | la sienne | celle qu'il livre | toutes | 4 |
| Payer une commande | non | la sienne | non | non | 4 |
| Marquer une commande livrée | non | non | celle qu'il livre | non | 5 |
| Lister toutes les commandes (route admin) | non | non | non | oui | 5 |
| Voir un profil | non | le sien | le sien | tous | 4 |
| Modifier un profil (`firstName`, `phone`) | non | le sien | le sien | le sien | 7 |
| Émettre ou révoquer un jeton partenaire | non | non | non | oui | 10 |

« non » sur une ressource qui existe ailleurs = la même réponse que si elle n'existait pas (404), pour ne rien révéler (étape 4). « non » sur une route réservée = 403 (étape 5).

**Parce que :**
- Le rôle est une donnée du compte, donc une colonne. Un `enum` Postgres refuse toute autre valeur en base, même par une requête SQL écrite à la main.
- Défaut `client` : un compte créé sans rôle explicite a le moins de droits possible.
- L'admin **voit** tout mais ne livre pas et ne paie pas : il ne peut pas falsifier une livraison ni un paiement au nom d'un client. Séparer « voir » et « agir » limite ce que vaut un compte admin volé.

**Écarté :**
- Une table `roles` + table de liaison (plusieurs rôles par compte) : aucun besoin ici, et chaque requête d'autorisation demanderait une jointure.
- Un booléen `is_admin` : ne sait pas représenter le livreur, et pousse à ajouter un booléen par rôle.

**Migration :** `20261213212841_user_roles`, additive (colonne avec défaut). Les 200 comptes existants deviennent `client`. SQL produit par `prisma migrate diff` (lecture seule) plutôt que `migrate dev`, qui peut réinitialiser la base. `db:drift` : « No difference detected ».

**Limites assumées :**
- Un compte a un seul rôle : un livreur qui veut commander a besoin d'un second compte.
- Le rôle n'a pas d'historique : on ne sait pas qui a promu un compte, ni quand.

## D15 – Stockage du mot de passe (bloc 2, étape 1)
**Choix :** Argon2id, fourni par Bun (`Bun.password`), avec les paramètres minimaux de l'OWASP : 19 Mio de mémoire, 2 passes, 1 fil (`src/passwords.ts`). Le hash stocké contient l'algorithme, les paramètres et un sel aléatoire de 16 octets (`$argon2id$v=19$m=19456,t=2,p=1$<sel>$<hash>`). L'inscription (`POST /v1/users`) hache puis insère ; elle ne renvoie que `id`, `firstName`, `createdAt`.

**Pourquoi pas SHA-256 :** SHA-256 est conçu pour être **rapide**. Une carte graphique en calcule des milliards par seconde : une base volée de hash SHA-256 tombe en quelques heures pour tous les mots de passe courants, et sans sel, deux comptes au même mot de passe ont le même hash (une seule attaque les ouvre tous, et des tables précalculées existent). Argon2id est **lent exprès** (12 ms mesurées par hash) et **gourmand en mémoire** (19 Mio par essai) : la mémoire est ce qui coûte cher sur une carte graphique, donc l'attaquant ne peut pas paralléliser massivement. Le sel rend chaque hash unique.

**Parce que :**
- Aucune dépendance : `Bun.password` est intégré au runtime (version épinglée du projet, Bun 1.3).
- Paramètres explicites plutôt que le défaut de Bun (64 Mio) : à 64 Mio, 50 connexions simultanées réservent 3,2 Go de mémoire. 19 Mio est le minimum OWASP et garde le serveur à l'abri d'un afflux de connexions.
- Paramètres stockés dans le hash : on pourra les durcir plus tard sans casser les anciens comptes (rehacher à la connexion suivante).
- 12 à 128 caractères, sans règle de composition (NIST 800-63B) : la longueur protège, les règles « majuscule + chiffre + symbole » poussent vers `Azerty1!`. Le maximum empêche d'envoyer un mot de passe de plusieurs mégaoctets à hacher.
- E-mail ramené en minuscules : `Nina@…` et `nina@…` sont le même compte. L'unicité repose sur la contrainte `UNIQUE` et `ON CONFLICT DO NOTHING`, pas sur « chercher puis insérer » (deux inscriptions simultanées ne passent pas toutes les deux).

**Écarté :**
- **bcrypt** : peu gourmand en mémoire (donc plus rapide sur carte graphique) et tronque silencieusement au-delà de 72 octets.
- **SHA-256, même salé** : trop rapide, voir plus haut.
- **Accepter puis ignorer un champ `role` à l'inscription** (lettre de l'énoncé : « quoi qu'on envoie ») : le groupe a choisi le refus 422 partout. Le compte n'est pas créé, et aucun admin non plus : l'intention de l'énoncé est tenue.

**Inscription avec un e-mail déjà pris : `409 EMAIL_TAKEN`** (choix du groupe). **Limite assumée :** cette réponse révèle qu'un compte existe pour cet e-mail (énumération, cas 2 du cours). Sans envoi d'e-mail de confirmation, on ne peut pas répondre la même chose aux deux cas sans tromper l'utilisateur. Le limiteur par IP (60 requêtes par minute) freine l'énumération ; la connexion, elle, ne révèle rien (étape 2).

**Vérifié** (`test/users.test.ts`, 5 tests) : compte créé avec le rôle `client`, clés exactes de la réponse, mot de passe absent de la réponse ; hash en base commençant par `$argon2id$` et ne contenant pas le mot de passe ; `role: admin` → 422 et 0 compte en base ; mot de passe de 5 caractères → 422 et 0 compte ; e-mail repris avec une autre casse → 409, 1 seul compte.

**Limites assumées :**
- Aucune vérification que le mot de passe n'a pas déjà fuité (liste Have I Been Pwned) : il faudrait un appel réseau ou une liste locale de plusieurs Go.
- Les paramètres Argon2id sont le minimum OWASP, pas un réglage mesuré en production.

## D16 – Qui crée un admin (bloc 2, étape 1)
**Choix :** **personne, par l'API.** L'inscription crée toujours un `client` (D15) et aucune route ne change un rôle. Les comptes `courier` et `admin` n'existent que par le seed (`bun run db:seed`, refusé hors `localhost`), c'est-à-dire par quelqu'un qui a déjà accès à la machine et à la base.

**Comptes de démonstration** (jeu de données : 2 clients, 1 livreur, 1 admin, demandé par l'énoncé) :

| E-mail | Rôle | Commandes |
|---|---|---|
| `client1@miamzy.test` | `client` | 25 (reprises du jeu existant) |
| `client2@miamzy.test` | `client` | 25 |
| `livreur@miamzy.test` | `courier` | aucune passée (les livraisons arrivent à l'étape 4) |
| `admin@miamzy.test` | `admin` | aucune |

**Mot de passe :** lu dans la variable `DEMO_PASSWORD` du `.env` (non versionné), haché avec Argon2id par `db/seed.ts`, un hachage par compte (chacun son sel). Le seed refuse de tourner si la variable manque ou fait moins de 12 caractères. **Aucun mot de passe n'est écrit dans le dépôt**, ni en clair ni haché. Les 200 autres comptes gardent un hash factice (`$seed$not-a-real-hash$…`) : personne ne peut s'y connecter.

**Parce que :**
- Une route « promouvoir en admin » est la cible la plus rentable de l'API : une seule faille d'autorisation dessus donne tout. Ne pas l'écrire, c'est ne pas avoir à la protéger.
- Les deux clients de démo sont deux comptes du jeu existant (`user1` et `user2`, adresse renommée **après** la répartition des commandes) : ils ont déjà 25 commandes chacun, ce qui sert aux preuves de l'étape 4. La répartition des 5 000 commandes ne change pas.

**Écarté :**
- Une route admin `PATCH /v1/users/{id}/role` : utile en production, mais une surface d'attaque de plus, et l'énoncé ne la demande pas.
- Un mot de passe de démo écrit dans le README ou le seed : c'est un secret dans le dépôt (étape 9).
- Le même hash copié sur les 4 comptes : 4 comptes avec un hash identique, exactement ce que le sel doit empêcher.

**Vérifié :** `bun run db:seed` affiche 202 comptes, dont les 4 de démo avec un hash `$argon2id$v=19$m=19456,t=2,p=1…`.

**Limites assumées :**
- En production, créer le premier admin demanderait un script d'administration (même principe : accès à la machine), pas encore écrit.
- Les 4 comptes de démo partagent le même mot de passe (hachés séparément) : acceptable pour une démo locale, jamais en production.

**Revue de code de la PR #14 (corrections avant fusion) :**
- **Une 500 provoquée par un client** : un prénom contenant un caractère NUL (`\u0000`) passait la validation du contrat, puis PostgreSQL refusait l'octet et l'API répondait 500. Le contrat refuse maintenant les caractères de contrôle et un prénom fait seulement d'espaces (`pattern` de `firstName`) : 422 avant toute requête. Testé (`users.test.ts`).
- **L'unicité de l'e-mail dépendait de chaque appelant** : l'index `UNIQUE` est sensible à la casse, seule la route d'inscription mettait l'adresse en minuscules. La base l'exige désormais (contrainte `users_email_lowercase`, migration écrite à la main car Prisma ne modélise pas les `CHECK`). Testé, sabotage compris : sans la contrainte, exactement le test « la base refuse une adresse en majuscules » échoue.
- **Le seed vérifie qu'il trouve chacun des 4 comptes de démo** : s'il en manque un, il s'arrête en erreur au lieu de laisser un compte sans mot de passe utilisable.
- Constaté, non réécrit (historique poussé) : la migration `user_roles` a été commitée sous `feat(db)` avec le schéma, au lieu d'un commit `chore(db)` séparé.

**Preuve de l'étape 1** (`preuves/bloc2/etape-1/`, rejouable, base fraîchement seedée) : inscription → 201 avec 3 clés ; `role: admin` → 422 ; table des utilisateurs : les 4 comptes de démo et le compte créé ont un hash `$argon2id$` ; 201 clients, 1 livreur, 1 admin ; 0 hash contenant le mot de passe envoyé (contrôle de bon sens seulement : il vaut 0 pour tout hash, la preuve que c'est de l'Argon2id est le préfixe `$argon2id$` affiché, et les tests vérifient le mot de passe contre le hash) ; 0 occurrence du mot de passe dans la réponse, avec témoin positif (le prénom envoyé est bien trouvé). L'API tourne sur le port 3100 pour les preuves : le 3000 est pris par un autre projet de la machine (`API=http://localhost:3100 bash preuves/bloc2/etape-1/capturer.sh`).

## D17 – Signature du jeton et routes privées par défaut (bloc 2, étape 2)
**Question de l'énoncé : quel algorithme de signature, et pourquoi ?**

**Choix :** JWT signé en **HS256** (HMAC-SHA256) avec `hono/jwt`, déjà fourni par Hono (aucune dépendance ajoutée). La clé vient de `JWT_SECRET` (`.env`, non versionné) ; sans elle, l'API refuse de démarrer, il n'y a pas de valeur par défaut. **L'algorithme est fixé côté serveur** (`verify(jeton, clé, "HS256")`) et jamais lu dans l'en-tête du jeton : un jeton qui annonce `alg: none` ou un autre algorithme est refusé (prouvé à l'étape 3).

**Parce que :**
- Une seule application signe et vérifie : une clé secrète partagée suffit. Un algorithme asymétrique (RS256, EdDSA) sert quand **d'autres** services doivent vérifier sans pouvoir signer ; ce n'est pas le cas ici.
- HS256 n'est sûr qu'avec une clé longue et aléatoire : 32 octets au moins, contrôlé à l'étape 9.
- Fixer l'algorithme à la vérification ferme deux attaques connues : le jeton `alg: none` (non signé) et la confusion d'algorithme (un jeton signé avec une clé publique utilisée comme secret HMAC).

**Écarté :** RS256 / EdDSA (une paire de clés à gérer pour rien) ; une bibliothèque JWT de plus (`jose`, `jsonwebtoken`) alors que Hono l'offre déjà ; des sessions en base (une lecture SQL par requête, et l'énoncé demande un jeton).

**Privé par défaut (choix du groupe : `/v1` gardé, toutes les routes privées, les publiques déclarées intentionnellement) :** trois verrous qui doivent tous céder pour qu'une route soit ouverte par erreur.
1. **Le contrat** (2.0.0) déclare `security: bearerAuth` au niveau global. Une opération n'est publique que si elle écrit `security: []` (aujourd'hui : `createUser`, `createToken`).
2. **Le code** : `operation()` exige un jeton valide **avant** la validation des paramètres et toute lecture en base (401 sinon). Une route publique s'écrit avec `publicOperation()`, une déclaration volontaire. Au démarrage, chacune vérifie que le contrat dit la même chose : une divergence et l'API refuse de démarrer.
3. **Le filet** `undeclaredRouteGuard` : une route écrite sans `operation()` ni `publicOperation()` n'a rien déclaré, sa réponse devient une 500 et rien ne sort.

Le jeton est lu une seule fois par le middleware `authenticate` (après le limiteur de débit), qui ne refuse rien lui-même : il range l'appelant vérifié (`auth`) ou l'erreur. C'est `operation()` qui décide.

**L'identité vient du jeton, plus du corps :** `POST /v1/orders` ne reçoit plus `userId` (rupture assumée du contrat 2.0.0, un `userId` envoyé donne 422). C'est la correction du cas 1 du cours à la source : l'identité ne peut plus être choisie par le client.

**Vérifié** (`test/auth.test.ts`) : les 5 routes du TP 1 sans jeton → 401 `UNAUTHENTICATED` et **0 appel à la base** (compteur) ; jeton illisible, schéma `Basic`, `Bearer` vide → 401 ; l'inscription reste publique (201 sans jeton) ; la commande est créée au nom du jeton, un `userId` forgé → 422 et 0 commande pour l'autre compte ; `publicOperation` sur une opération privée et `operation` sur une publique lèvent une erreur au démarrage ; une route oubliée renvoie 500 sans son contenu. Les 44 tests du TP 1 passent toujours, avec le jeton de l'utilisateur de test.

**Limites assumées :**
- Le filet n'empêche pas une route non déclarée de **s'exécuter** (ses effets en base ont lieu) : il empêche seulement sa réponse de sortir. Les deux premiers verrous restent la vraie protection.
- Un jeton émis reste valable jusqu'à son expiration (15 minutes au plus) : on ne peut pas le révoquer avant (pas de liste de révocation pour les jetons d'accès).
- Une route inconnue sans jeton répond 404 `ROUTE_NOT_FOUND` : elle révèle qu'une route n'existe pas, sans rien ouvrir.

## D18 – Contenu du jeton et connexion (bloc 2, étape 2)
**Question de l'énoncé : que met-on dans le jeton, et surtout pas ?**

**Choix :** `POST /v1/tokens` (publique, `publicOperation`) échange `{email, password}` contre `{accessToken, tokenType: "Bearer", expiresIn}` (201). Le jeton contient **exactement** quatre champs :

| Champ | Sens | Pourquoi |
|---|---|---|
| `sub` | id du compte (UUIDv7) | Identité de l'appelant, seule source de « qui » dans les routes (D17). |
| `role` | `client`, `courier` ou `admin` | Décider des droits sans lecture en base à chaque requête. |
| `iat` | date d'émission | Traçabilité ; vérifiée par `hono/jwt` (pas de jeton daté du futur). |
| `exp` | date d'expiration | 15 minutes au plus (D19). |

**Surtout pas :** e-mail, téléphone, prénom, hash, mot de passe, ni aucune donnée personnelle ou secrète. Le contenu d'un JWT est du base64, **lisible sans la clé** par quiconque l'intercepte (journaux de proxy, historique du navigateur, capture d'écran). La signature empêche de le **modifier**, pas de le **lire**.

**Mauvais identifiants : même réponse, même temps.**
- Compte inconnu et mauvais mot de passe : `401 INVALID_CREDENTIALS`, « E-mail ou mot de passe incorrect. », corps identique au caractère près. Corrige le second problème du cas 2 du cours (deux messages différents révèlent quels comptes existent).
- Même temps de réponse : quand l'e-mail est inconnu, le mot de passe est quand même vérifié contre un hash leurre (Argon2id d'une valeur aléatoire). Sans cela, l'absence des 12 ms d'Argon2 trahirait les comptes inexistants, même avec un message identique.
- `201` et non `200` : le jeton est une ressource créée (comme une commande), cohérent avec le contrat.

**Écarté :**
- Mettre l'e-mail ou le prénom dans le jeton « pour éviter une requête » : données personnelles lisibles par tous.
- Ne mettre que `sub` et relire le rôle en base à chaque requête : changement de rôle immédiat, mais une requête SQL de plus par appel. Le groupe a choisi le rôle dans le jeton ; contrepartie ci-dessous.
- Distinguer « compte inconnu » (404) et « mauvais mot de passe » (401) : c'est l'énumération du cas 2.

**Vérifié** (`test/tokens.test.ts`, 5 tests) : bons identifiants → 201, `expiresIn` ≤ 900, le jeton ouvre `GET /v1/orders` ; en-tête `alg: HS256`, clés du contenu exactement `exp, iat, role, sub`, `sub` = id en base, `exp - iat` ≤ 900, ni e-mail, ni téléphone, ni mot de passe, ni hash dans le contenu décodé ; mauvais mot de passe et compte inconnu → 401, corps identiques ; compte au hash illisible (seed) → 401 et non 500 ; un compte passé `courier` en base reçoit un jeton `role: courier`.

**Limites assumées :**
- Le rôle est figé dans le jeton : un compte rétrogradé garde ses anciens droits jusqu'à l'expiration (15 minutes au plus).
- Les comptes du seed au hash factice échouent sans passer par Argon2 (réponse plus rapide) : leur existence se devine au chronomètre. Ils ne servent qu'au jeu de démonstration.
- L'égalité des temps n'est pas mesurée statistiquement : elle repose sur le même calcul Argon2id dans les deux cas.

## D19 – Durée de vie du jeton et expiration (bloc 2, étape 2)
**Question de l'énoncé : quelle durée de vie, et que se passe-t-il quand il expire ?**

**Choix :** **15 minutes** (`JWT_TTL_SECONDS=900`). La durée est configurable pour tester l'expiration sans attendre, mais bornée : une valeur hors de 1 à 900 empêche l'API de démarrer (pas de jeton de 24 h par erreur de configuration). À l'expiration : **401 `TOKEN_EXPIRED`**, « Le jeton a expiré : reconnectez-vous (POST /v1/tokens). » **Pas de jeton de rafraîchissement** (choix du groupe) : le client se reconnecte.

**Parce que :**
- Un jeton volé (journal, poste partagé, extension de navigateur) ne vaut que jusqu'à son expiration, et on ne peut pas le révoquer avant (D17). 15 minutes bornent la fenêtre de l'attaquant.
- `TOKEN_EXPIRED` distinct de `UNAUTHENTICATED` : c'est le seul cas qu'on explique au client, parce que la réponse lui dit quoi faire (se reconnecter) et n'aide pas à fabriquer un jeton. Une signature fausse ou un jeton modifié reste `UNAUTHENTICATED`, sans détail.
- L'expiration est vérifiée par `hono/jwt` (`exp`, en secondes UTC, aucune dépendance à un fuseau horaire).

**Écarté :**
- **Jeton de rafraîchissement** (jeton long en base, révocable, qui redonne un jeton d'accès) : meilleure expérience (pas de mot de passe toutes les 15 minutes), mais une route, une table et des tests de plus. À ajouter si l'application mobile le demande.
- Durée longue (24 h, 7 jours) : la fenêtre d'un jeton volé devient une journée ou une semaine.
- Durée non bornée dans la configuration : un `JWT_TTL_SECONDS=86400` passerait sans bruit.

**Vérifié** (`test/expiry.test.ts`) : un jeton émis il y a 16 minutes → 401 `TOKEN_EXPIRED` avec « reconnectez-vous » ; **témoin** : un jeton émis il y a 14 minutes est accepté (le test n'est pas muet) ; plafond à 900 secondes. La preuve de l'étape attend réellement l'expiration avec `JWT_TTL_SECONDS=2`.

**Revue de code de la PR #15 (corrections avant fusion) :**
- **Un jeton forgé et expiré recevait `TOKEN_EXPIRED`** (« reconnectez-vous ») au lieu du refus générique : `hono/jwt` contrôle `exp` **avant** la signature. On ne répond « expiré » que si la signature est bonne (`isSigned`, revérification sans contrôle de `exp`) ; sinon `UNAUTHENTICATED`. Testé, sabotage compris : sans ce contrôle, exactement le test « forgé ET expiré » échoue.
- **Un jeton bien signé sans `exp` valait pour toujours** (`hono` ne contrôle `exp` que s'il est présent) : refusé en 401.
- **En-tête `Authorization`** lu par `/^Bearer +(\S+)$/i` : plusieurs espaces acceptés (RFC 7235), du texte après le jeton refusé (avant : l'inverse).
- **Le plafond de 900 secondes est testé** : la lecture de `JWT_TTL_SECONDS` est dans `parseTtlSeconds` (0, 901, 86400, `abc`, vide, 1.5 et -5 refusés).
- **Les preuves du TP 1 sont figées au contrat 1.x** (choix du groupe) : depuis le jeton obligatoire, leurs scripts reçoivent 401 ou 422. `preuves/README.md` dit comment les rejouer (revenir au dernier commit du TP 1).
- Reporté à l'étape 9, comme prévu en D17 : refuser une `JWT_SECRET` de moins de 32 caractères.

**Limites assumées :**
- Le client retape son mot de passe toutes les 15 minutes d'activité : acceptable pour le TP, gênant pour une vraie application.
- Les horloges du serveur et du client peuvent différer : le client doit se fier au 401, pas à `expiresIn`.

**Preuve de l'étape 2** (`preuves/bloc2/etape-2/`, API lancée avec `JWT_TTL_SECONDS=2`) : connexion → 201, jeton `HS256` dont le contenu décodé est `{sub, role, iat, exp}` ; mauvais mot de passe et compte inexistant → 401 `INVALID_CREDENTIALS`, corps identiques ; les 5 routes du TP 1 sans jeton → 401 ; un jeton neuf → 200, puis 401 `TOKEN_EXPIRED` 3 secondes plus tard. Les captures de connexion utilisent un compte de preuve au mot de passe jetable : `DEMO_PASSWORD` n'apparaît dans aucune sortie (`preuves/bloc2/lib.sh` le lit sans l'afficher).

## D20 – Le code vérifie le jeton, il ne le lit pas (bloc 2, étape 3)
**Question de l'énoncé : votre code lit-il le jeton, ou le vérifie-t-il ? Cherchez la ligne.**

**Réponse :** il le **vérifie**. La seule ligne qui ouvre un jeton est `apps/api/src/auth.ts`, dans `verifyAccessToken` :

```ts
payload = await verify(token, config.secret, ALG); // ALG = "HS256"
```

`verify` contrôle que le jeton a 3 parties et que l'en-tête annonce bien `HS256`, vérifie `exp`, `iat` et `nbf`, puis recalcule la signature HMAC avec **notre** clé et la compare à celle du jeton (ordre lu dans le code de `hono` 4.13.19 : les dates passent **avant** la signature, d'où la revérification de la signature avant de répondre `TOKEN_EXPIRED`, voir la revue de la PR #15 en D19). Le contenu n'est utilisé qu'**après** ces contrôles, puis sa forme est revérifiée (`sub` est un UUID, `role` est l'un des trois rôles). Recherche dans `src/` : aucun `decode(` ni `atob(` sur un jeton ; `decode` n'est utilisé que dans les tests, pour fabriquer des jetons falsifiés.

**La différence avec le cas 3 du cours :** `JSON.parse(atob(token.split('.')[1]))` **lit** la partie du milieu et ignore la troisième (la signature). N'importe qui peut alors réécrire `"role": "membre"` en `"role": "coach"`, réencoder en base64 et être cru sur parole. Lire et vérifier ne sont pas le même verbe.

**Vérifié** (`test/forgery.test.ts`) :
- rôle réécrit à la main (`client` → `admin`) en gardant la signature d'origine → 401 ;
- identité réécrite (`sub` d'un autre compte) → 401 ;
- jeton bien formé signé avec une autre clé → 401 ;
- **témoin** : le même contenu signé avec la bonne clé → 200 (les refus ne viennent pas d'un jeton mal fabriqué par le test).

**Sabotage** (fait à la main, fichier restauré par git) : remplacer `verify(...)` par `decode(token).payload`, c'est-à-dire « lire au lieu de vérifier ». Résultat : 4 tests rouges sur 69, exactement les 3 tests de falsification ci-dessus et le test du jeton expiré (`decode` ne regarde pas non plus `exp`). Aucun test sans rapport n'a cassé. Le sabotage sera rejoué par script à l'étape 11.

**Limite assumée :** la sécurité repose entièrement sur le secret de la clé (`JWT_SECRET`). Une clé courte ou fuitée permet de signer de vrais faux jetons : longueur et absence de fuite sont traitées à l'étape 9.

## D21 – Un jeton sans signature est refusé (bloc 2, étape 3)
**Question de l'énoncé : que fait votre API d'un jeton sans signature ?**

**Réponse :** elle le refuse en **401 `UNAUTHENTICATED`**, comme tout autre jeton invalide, sans dire pourquoi. Trois formes de « jeton sans signature » sont testées :

| Jeton forgé | Ce que tente l'attaquant | Refusé par |
|---|---|---|
| En-tête `{"alg":"none"}` (et `None`, `NONE`), signature vide | Faire croire que le jeton n'a pas besoin de signature | `hono/jwt` : `none` n'est pas un algorithme accepté (`JwtHeaderInvalid`) |
| En-tête `HS256` gardé, signature vide (`a.b.`) | Garder un en-tête crédible sans signer | La signature recalculée ne correspond pas |
| En-tête `HS256` gardé, signature et dernier point retirés (`a.b`) | Idem | Format refusé avant tout calcul : 3 parties attendues |

**Revue de code de la PR #16 (corrections avant fusion) :** le témoin signait le rôle `client` alors que les faux jetons portent `admin` : il ne prouvait pas que leur 401 vient de la signature et non du rôle. Il signe maintenant exactement le même contenu (`admin`). Les tests « identité changée », « signature retirée » et « HS512 » vérifient aussi le code `UNAUTHENTICATED`, plus seulement le statut 401. L'ordre des contrôles de `verify` (D20) et la raison du refus de `a.b` (tableau ci-dessus) sont corrigés d'après le code de `hono`.
| Signé avec **notre** clé mais en `HS512` | Changer d'algorithme (confusion d'algorithme) | Notre code : l'algorithme attendu est fixé à `HS256` (D17) |

**Parce que :** la vulnérabilité historique `alg: none` venait de bibliothèques qui lisaient l'algorithme **dans le jeton** et acceptaient « aucun ». Notre code ne lit jamais l'algorithme dans le jeton : il impose `HS256`.

**Vérifié** (`test/forgery.test.ts`, 3 tests de plus, 72 au total) : les 3 variantes `none`, les 2 jetons sans signature et le jeton HS512 → 401.

**Sabotage** (fait à la main, fichier restauré par git) : faire confiance à l'algorithme annoncé par le jeton (`verify(jeton, clé, decode(jeton).header.alg)`). Résultat : 1 test rouge sur 72, exactement celui du HS512. Les variantes `none` restent refusées même sabotées, parce que `hono/jwt` n'implémente pas `none` : c'est la bibliothèque qui protège ici, pas notre code. On l'écrit plutôt que de s'en attribuer le mérite.

**Erreur commise et corrigée :** la première version du sabotage importait `decodeHeader`, que `hono/jwt` n'exporte pas. Tous les fichiers de test ont planté au chargement (« 0 pass, 12 fail ») : un faux résultat qui aurait pu passer pour une preuve. Seule la lecture de l'erreur l'a montré (même piège qu'en D12).

**Limite assumée :** la protection contre `none` dépend en partie de `hono/jwt` (version épinglée 4.13.19). Une mise à jour de la bibliothèque doit être suivie des tests de ce fichier.

**Preuve de l'étape 3** (`preuves/bloc2/etape-3/`, rejouable) : à partir du vrai jeton de `client1` (témoin : 200), trois jetons forgés contre l'API qui tourne : rôle réécrit en `admin` avec la signature d'origine → 401 ; `alg: none` sans signature → 401 ; même contenu signé avec une autre clé → 401. Les jetons affichés sont ceux d'un compte de démo local et expirent 15 minutes après la capture.

**Erreur de la première capture :** le contenu forgé finissait par un saut de ligne ajouté par `jq` avant l'encodage base64. Le refus restait juste (la signature ne correspond pas dans tous les cas), mais le jeton montré n'était pas celui qu'un attaquant fabriquerait. Corrigé (`jq -j`), capture rejouée.

## D22 – L'identité des requêtes vient du jeton (bloc 2, étape 4)
**Question de l'énoncé : d'où vient l'identité du client dans vos requêtes à la base ?**

**Choix :** **uniquement du jeton vérifié** (`auth.userId`, D17), jamais de l'URL, d'un paramètre ou du corps. La liste des commandes filtre `AND user_id = ${auth.userId}` ; le paramètre `?userId=` est **supprimé** du contrat (2.0.0, complété avant toute publication). Un `?userId=` encore envoyé est un paramètre inconnu, sans effet : la liste reste celle de l'appelant.

**Parce que :** c'est la correction du cas 1 du cours. Quand l'identité vient de l'URL (`/v1/bulletins/2088`, `?userId=…`), changer un chiffre suffit à lire les données d'un autre. Le jeton, lui, est signé par le serveur : l'appelant ne peut pas choisir l'identité qu'il contient (étape 3).

**Où l'identité est lue :** `operation()` passe `auth` (jeton vérifié) à chaque handler privé. Aucune route n'a d'autre source d'identité :

| Route | Identité utilisée |
|---|---|
| `GET /v1/orders` | `user_id = auth.userId` (ce commit) |
| `POST /v1/orders` | `user_id = auth.userId` à l'insertion (D17) |
| `GET /v1/orders/{id}`, paiement, profil | l'`id` de l'URL désigne la ressource, `auth` décide si on la montre (D24) |

**Écarté :**
- Garder `?userId=` en le comparant au jeton (403 s'il diffère) : un paramètre qui ne peut avoir qu'une seule valeur valide est inutile, et chaque comparaison est une occasion d'oublier.
- Rejeter `?userId=` en 400 : les paramètres de requête inconnus ne sont validés nulle part dans l'API (limite déjà présente au TP 1). L'ignorer est sans danger puisqu'il n'est plus lu.

**Vérifié** (`test/ownership.test.ts`) : Léa (2 commandes) et Bob (1) dans le même restaurant : la liste de Léa contient ses 2 commandes et rien d'autre, celle de Bob sa seule commande ; `?userId=<Bob>` envoyé par Léa ne renvoie aucune commande de Bob.

**Limite assumée :** un paramètre de requête inconnu est ignoré en silence, alors qu'un champ inconnu du corps est refusé (422). Asymétrie héritée du TP 1.

## D23 – Ce que voient un livreur et un admin (bloc 2, étape 4)
**Question de l'énoncé : que voit un livreur ? Un admin ?**

**Choix :** une colonne `orders.courier_id` (nullable, clé étrangère vers `users`, `ON DELETE RESTRICT`, index `(courier_id, id DESC)`) dit qui livre la commande. Le choix de ce qu'on voit est une **condition SQL** selon le rôle du jeton, dans `src/routes/orders.ts` :

| Rôle | Liste `GET /v1/orders` | Une commande `GET /v1/orders/{id}` |
|---|---|---|
| `client` | `user_id = moi` | `user_id = moi` |
| `courier` | `courier_id = moi` | `courier_id = moi` |
| `admin` | `user_id = moi` (aucune) | toutes |

L'admin **lit** toute commande mais sa liste reste la sienne : la liste de toutes les commandes est une route réservée, distincte (étape 5). Ainsi, une même route ne renvoie jamais « tout » selon un `if` sur le rôle caché au milieu d'une requête de liste.

**Parce que :**
- Filtrer dans la requête (`WHERE … AND courier_id = $moi`), pas après coup en mémoire : la base ne renvoie pas ce que l'appelant ne doit pas voir, la pagination reste juste (une page de 20 contient 20 commandes visibles), et rien ne peut « fuir » par un oubli de filtre en JavaScript.
- Une colonne plutôt qu'une table de livraisons (choix du groupe) : une commande a au plus un livreur, et l'étape 5 a seulement besoin de savoir qui peut la marquer livrée.
- `ON DELETE RESTRICT` écrit explicitement : pour une relation optionnelle, Prisma met `SET NULL` par défaut, ce qui ferait disparaître en silence le livreur d'une commande livrée (piège déjà vu au TP 1 avec les codes promo).

**Seed :** le livreur de démo livre une commande payée sur 5 (1 000 commandes, choix déterministe `n % 5 = 0`). Hasard de l'arithmétique modulo : il livre les 25 commandes de `client1` et aucune de `client2`. C'est pratique pour la preuve (le livreur voit les commandes de l'un, pas de l'autre), mais ce n'est pas une répartition réaliste.

**Écarté :**
- Table `deliveries` (commande, livreur, dates) : historique des affectations, mais une jointure de plus pour chaque contrôle d'accès, sans besoin dans le TP.
- `GET /v1/orders` qui renvoie tout pour l'admin : la même route aurait deux comportements selon le rôle, et un bug sur le rôle ouvrirait toutes les commandes à un client.

**Migration :** `20261213214401_order_courier`, additive (colonne nullable, index, clé étrangère). `db:drift` : « No difference detected ».

**Vérifié** (`test/ownership.test.ts`) : le livreur affecté à une commande de Léa la voit seule dans sa liste, la lit (200), et la commande de Bob lui répond 404 ; l'admin lit la commande de Bob (200) et sa liste est vide.

**Revue de code de la PR #17 (corrections avant fusion) :** `fetchOrder` exige l'appelant (`auth` obligatoire) : un oubli ne peut plus ouvrir toutes les commandes sans erreur de typage. `ownOrders` traite chaque rôle explicitement (`switch` exhaustif) : un rôle ajouté sans être traité casse la compilation au lieu de tomber par défaut sur le filtre client. Le script de preuve n'utilise plus `date +%N` (absent sur macOS : clés d'idempotence identiques dans la même seconde) et complète le base64 du jeton à la bonne longueur ; preuve rejouée. Constaté, déjà dans les limites de D24 : la clé d'idempotence unique pour toute l'API.

**Limites assumées :**
- La base ne vérifie pas que `courier_id` désigne bien un compte de rôle `courier` (une contrainte `CHECK` ne peut pas lire une autre table) : c'est le seed, seul à affecter des livreurs, qui le garantit.
- Aucune route n'affecte un livreur : c'est le seed. Une vraie application aurait un écran de dispatch.

## D24 – La ressource d'un autre : 404, pas 403 (bloc 2, étape 4)
**Question de l'énoncé : 404 ou 403 quand la commande est à quelqu'un d'autre ? Justifiez.**

**Choix (du groupe) : 404**, avec **exactement le même corps** que pour une ressource qui n'existe pas (`ORDER_NOT_FOUND`, `USER_NOT_FOUND`). Appliqué aux trois accès par identifiant :

| Accès | Condition SQL ajoutée | Sinon |
|---|---|---|
| `GET /v1/orders/{id}` | visible selon le rôle (D23) | 404 `ORDER_NOT_FOUND` |
| `POST /v1/orders/{id}/payments` | `user_id = moi` (seul le client de la commande la paie), dans le `SELECT … FOR UPDATE` | 404 `ORDER_NOT_FOUND`, rien n'est écrit |
| `GET /v1/users/{id}` | `id = moi`, sauf pour un admin | 404 `USER_NOT_FOUND` |

**Parce que :**
- Un 403 dit « cette commande existe, mais elle n'est pas à vous ». C'est une information : un attaquant qui essaie des identifiants apprend lesquels existent (combien de commandes, à quel rythme). Le 404 ne lui apprend rien de plus que s'il avait tapé n'importe quoi.
- Du point de vue de l'appelant, c'est vrai : dans **son** périmètre, cette commande n'existe pas.
- La condition est **dans la requête** (`WHERE id = $1 AND user_id = $moi`), pas un `if` après lecture : il n'y a qu'un seul chemin pour « introuvable », donc une seule réponse possible, impossible de répondre différemment par mégarde.

**Où le 403 reste juste :** pour une **route** réservée à un rôle (étape 5). Le client sait déjà que la route admin existe (elle est dans le contrat public) ; lui répondre 403 « réservé à l'admin » ne révèle rien.

**Écarté :** 403 sur la ressource d'un autre (plus explicite pour le client honnête, mais révèle l'existence) ; un `if (order.user_id !== moi)` après lecture (deux chemins, deux réponses possibles).

**Vérifié** (`test/ownership.test.ts`, 4 tests) :
- commande de Bob lue par Léa : 404, corps **identique au caractère près** à celui d'une commande inexistante, sans l'id de Bob ;
- profil de Bob lu par Léa : 404, corps identique à un compte inexistant ; témoin : son propre profil → 200 ;
- Léa paie la commande de Bob : 404, **0 paiement** en base, la commande reste `pending` ; témoin : Bob la paie → 201 ;
- l'admin lit le profil de Bob → 200.

**Sabotage** (fait à la main) : retirer `AND user_id = …` du paiement → 1 test rouge sur 80, exactement « payer la commande d'un autre ». **Erreur commise pendant ce sabotage :** la restauration par `git checkout` a remis le fichier dans l'état du dernier commit et effacé la modification de cette question, pas encore commitée. Repérée tout de suite (`git status`), réappliquée, tests de nouveau verts. Pour la suite, les sabotages se font sur une copie de sauvegarde, comme le fera le script de l'étape 11.

**Limites assumées :**
- La clé d'idempotence est unique pour **toute** l'API : si Léa réutilise une clé que Bob a déjà employée, elle reçoit `409 IDEMPOTENCY_KEY_REUSED` (« déjà servi pour une autre commande »), ce qui révèle qu'un autre compte l'a utilisée. Sans danger pratique tant que les clés sont aléatoires (UUID), mais à corriger en rendant la clé unique par client.
- Le 404 rend le diagnostic plus difficile pour un client honnête qui se trompe de compte.

**Preuve de l'étape 4** (`preuves/bloc2/etape-4/`, rejouable sur une base fraîchement seedée) : les mêmes requêtes avec `client1` et `client2`, côte à côte : chacun liste ses 25 commandes (1 seul client distinct), lit sa commande et son profil (200) et reçoit 404 pour ceux de l'autre ; `client2` lisant la commande de `client1` reçoit le même corps qu'une commande inexistante ; `client1` paie la commande en attente de `client2` → 404, 0 paiement, toujours `pending` ; témoin : `client2` la paie → 201, `paid`. Livreur : ses livraisons seulement (404 sur une commande qu'il ne livre pas) ; admin : liste vide, mais lit toute commande et tout profil. Limite d'affichage : `printf` aligne en octets, les lettres accentuées décalent la colonne d'un caractère.

## D25 – Où vit le contrôle du rôle (bloc 2, étape 5)
**Question de l'énoncé : où placez-vous le contrôle pour ne jamais l'oublier sur une nouvelle route ?**

**Choix :** **dans le contrat, appliqué à un seul endroit du code.**
- Chaque opération privée du contrat déclare ses rôles : `x-roles: [client]`, `x-roles: [admin]`… (extension OpenAPI, contrat 2.1.0).
- `operation()` (`src/http.ts`), par lequel passe **toute** route privée, lit ces rôles et refuse un autre rôle en **403 `FORBIDDEN`** (« Action réservée au rôle : admin. ») **avant** la lecture des paramètres, du corps et de la base. Le handler ne s'exécute pas sans ce contrôle : on ne peut pas l'oublier dans un handler.
- **Refus par défaut :** une opération privée sans `x-roles` n'est ouverte à personne. Plutôt que de deviner, l'API **refuse de démarrer** (« getUser ne déclare aucun rôle (x-roles) dans le contrat. »). Une nouvelle route est fermée tant qu'on n'a pas écrit à qui elle s'ouvre.

Avec D17, la chaîne complète pour une requête : limiteur → jeton (401) → rôle (403) → paramètres (400) → corps (422) → handler → ressource de l'appelant ou non (404).

**Rôles par opération :**

| Opération | `x-roles` |
|---|---|
| `listOrders`, `getOrder`, `getUser` | `client`, `courier`, `admin` |
| `createOrder`, `payOrder` | `client` |
| `updateOrderStatus` (`PATCH /v1/orders/{id}`) | `courier` |
| `adminListOrders` (`GET /v1/admin/orders`) | `admin` |
| `createUser`, `createToken` | aucun (publiques, `security: []`) |

**Parce que :**
- Le cas 5 du cours (« le bouton n'apparaît que pour l'admin ») montre une règle placée au mauvais endroit, dans le front. Ici, la règle est dans le contrat (lisible par tous, relue en revue) et appliquée par le serveur.
- Un contrôle écrit dans chaque handler (`if (auth.role !== "admin")`) s'oublie à la première route copiée-collée. Un contrôle qui fait partie du passage obligé ne s'oublie pas.
- 403 et non 404 : la route est dans le contrat public, son existence n'est pas un secret (D24).

**Écarté :**
- Un middleware par préfixe d'URL (`/v1/admin/*` réservé à l'admin) : la règle dépend du nom du chemin, et une route admin rangée ailleurs serait ouverte.
- Une liste de rôles dans le code, à côté du contrat : deux sources qui peuvent diverger. Le contrat est déjà la source de vérité (D5).
- Un rôle par défaut (« tous les connectés ») quand `x-roles` manque : c'est l'ouverture par défaut que l'énoncé demande d'éviter.

**Vérifié** (`test/roles.test.ts`, 4 tests) : un livreur et un admin qui créent une commande → 403 avec le message attendu, 0 commande en base ; un admin qui paie la commande d'un client → 403, 0 paiement ; un livreur qui envoie un corps illisible reçoit 403 et non 400 (le rôle passe avant le corps) ; témoin : le client crée sa commande (201).

**Sabotage** (sur une copie de sauvegarde, restaurée ensuite) : retirer `x-roles` de `getUser` dans le contrat. Résultat : 27 tests rouges, **tous** avec l'erreur « getUser ne déclare aucun rôle (x-roles) dans le contrat. » (l'application refuse de se construire) ; les 6 tests restés verts ne construisent pas d'application (tests unitaires du limiteur). **Pourquoi 33 et non 84** (relevé par la revue de la PR #18) : un fichier de test qui construit l'application dès son chargement (`const call = client()` en tête de fichier) plante à l'import ; Bun le compte comme un échec et n'exécute pas ses tests, qui ne sont donc pas comptés. Rejoué après les corrections de la revue : 30 rouges, 7 verts, « Ran 37 tests across 14 files » sur 100 tests en temps normal, même message d'erreur partout.

**Limites assumées :**
- `x-roles` est une extension maison : les outils OpenAPI standards (générateurs de clients, documentation) l'affichent sans la comprendre.
- Le rôle vient du jeton : un changement de rôle prend effet à l'expiration du jeton (D18).

## D26 – Les routes réservées (bloc 2, étape 5)
**Question de l'énoncé : quelles routes sont réservées, et à quel rôle ?**

**Choix :**

| Route | Réservée à | Ce qu'elle fait |
|---|---|---|
| `GET /v1/admin/orders` | `admin` | Toutes les commandes de tous les clients, même pagination que `GET /v1/orders` (curseur, 100 au plus). Seule route dont le périmètre est « tout ». |
| `PATCH /v1/orders/{id}` `{"status":"delivered"}` | `courier` | Passe une commande **qu'il livre** de `paid` à `delivered`. |
| `POST /v1/orders`, `POST /v1/orders/{id}/payments` | `client` | Commander et payer (un livreur ou un admin reçoit 403). |

**Passage à « livrée » :** une seule instruction SQL fait les trois contrôles, `UPDATE orders SET status = 'delivered' WHERE id = $1 AND courier_id = $moi AND status = 'paid'`, et lit dans le même instantané (CTE) le statut qui explique un refus : pas une de ses livraisons → 404 (comme à l'étape 4) ; une de ses livraisons mais pas payée, ou déjà livrée → 409 `INVALID_STATUS_TRANSITION` avec le statut actuel. Le corps n'accepte que `delivered` (enum du contrat) : un statut inconnu est refusé en 422 avant le handler.

**Parce que :**
- Une route admin **séparée** plutôt que `GET /v1/orders` qui renverrait tout pour l'admin : un bug sur le rôle dans la route partagée ouvrirait toutes les commandes à n'importe quel client. Ici, la seule route qui renvoie tout est fermée à tout autre rôle par le contrat (D25).
- La logique de pagination est partagée (`orderPage(sql, params, scope)`), et le périmètre (`scope`) est toujours fourni par la route, jamais par la requête : la route admin passe `true`, la route client passe `user_id = moi`.
- `UPDATE … WHERE … AND status = 'paid'` en une requête : deux livreurs (ou deux clics) simultanés ne peuvent pas « livrer » deux fois, et il n'y a pas de fenêtre entre la lecture du statut et l'écriture.
- L'admin ne livre pas (D14) : séparer « voir » et « agir ».

**Écarté :** `POST /v1/orders/{id}/delivery` (un verbe déguisé en ressource ; `PATCH` du statut correspond à ce que demande l'étape 7, « un statut qui n'existe pas : 422 ») ; laisser l'admin changer n'importe quel statut (pas demandé, et un compte admin volé pourrait marquer livrées des commandes jamais livrées).

**Vérifié** (`test/roles.test.ts`, 6 tests de plus, 90 au total) : la route admin renvoie les commandes de Léa **et** de Bob ; client → 403 « Action réservée au rôle : admin. » sans aucune donnée, livreur → 403, sans jeton → 401 ; le livreur passe sa commande payée à `delivered` (base comprise) ; le client → 403 « … rôle : courier. », statut inchangé ; un autre livreur → 404, statut inchangé ; commande `pending` puis déjà `delivered` → 409, statut inchangé.

**Revue de code de la PR #18 (corrections avant fusion) :**
- **`delivered` était présenté comme additif (2.1.0)** alors qu'un décodeur strict construit sur un contrat précédent le refuse. Choix du groupe : aucune version 2.x n'étant publiée, il rejoint la rupture 2.0.0 déjà assumée (« complété à l'étape 5, avant publication »), avec la restriction de créer et payer au rôle `client`. Vérifié avec `scripts/compat.ts` contre le contrat publié (1.1.0, `main`) : une vraie commande passée à `delivered` → « app TOLÉRANTE : 1 RUPTURE », `/status must be equal to one of the allowed values` ; témoin : la même commande en `paid` → aucune rupture. La 2.1.0 ne garde que l'additif : `x-roles`, 403, deux routes.
- **Le 409 pouvait citer un statut périmé** (relu par une seconde requête, après un paiement concurrent) : refus et statut viennent maintenant de la même instruction SQL.
- **`x-roles` mal écrit** (`admn`, ou `admin` sans liste) changeait en silence qui a accès : refus au démarrage (`checkRoles`, testé).
- **Tests ajoutés** : statut inconnu → 422 et statut inchangé ; l'admin qui livre → 403 ; le second 409 vérifie le code, le message et le statut inchangé.
- Le script de preuve s'arrête s'il ne trouve pas de commande à livrer, au lieu de « réussir » en envoyant ses requêtes sur `/v1/orders/`.

**Limites assumées :**
- Aucun historique des changements de statut (qui a livré, quand) : il faudrait une table d'événements.
- Le livreur ne peut pas annuler une livraison marquée par erreur.

**Preuve de l'étape 5** (`preuves/bloc2/etape-5/`, base fraîchement seedée) : `GET /v1/admin/orders` avec l'admin → 200, 100 commandes de 100 clients différents sur la première page (contre 25 commandes d'un seul client pour `client1` sur `GET /v1/orders`) ; avec un client → 403 `FORBIDDEN` ; sans jeton → 401. Sur une commande de `client1` livrée par le livreur de démo : le client → 403 et statut toujours `paid` ; le livreur → 200 et `delivered` en base ; une seconde fois → 409. **Erreur corrigée :** la première capture annonçait « appartenant à client1 » sans que la requête le garantisse (le livreur livre 1 000 commandes de clients variés) ; la requête filtre maintenant le client et le livreur, et la ligne affiche les deux, lus en base.

## D27 – Combien d'essais, quel délai de blocage (bloc 2, étape 6)
**Question de l'énoncé : combien d'essais, et quel délai de blocage ?**

**Choix (groupe) :** **5 échecs** sur un même compte en **15 minutes** bloquent la connexion à ce compte pendant **15 minutes**.
- Le 6e appel reçoit **429 `LOGIN_LOCKED`** avec `Retry-After` (secondes restantes : 900 juste après le blocage, 300 dix minutes plus tard).
- **Pendant le blocage, même le bon mot de passe est refusé.** Le contrôle se fait **avant** la vérification du mot de passe (`guard.attempt(account, ip)` dans `src/routes/tokens.ts`, qui contrôle le blocage puis compte l'essai d'avance, avant tout `await` : voir la revue ci-dessous) : sinon une réponse 201 au milieu des 429 dirait à l'attaquant qu'il a trouvé.
- Une connexion réussie remet le compteur du compte à zéro. À la fin d'un blocage, le compte a de nouveau 5 essais.
- Fenêtre fixe qui commence au premier échec (`src/login-guard.ts`) : 4 échecs puis un 5e 16 minutes plus tard ne bloquent pas. Proposition de l'agent, le groupe avait fixé le seuil et la durée, pas la façon de compter. **Limite (relevée en revue) :** à cheval sur deux fenêtres, 4 échecs en fin de fenêtre puis 4 au début de la suivante passent : 8 essais en quelques minutes au pire, au lieu de 5. Une fenêtre glissante (garder la date de chaque échec) l'éviterait ; écartée pour rester simple, le plafond réel reste de l'ordre de 10 essais par quart d'heure.
- **Clé du compte : l'e-mail tapé, qu'il existe ou non.** Un e-mail inconnu se bloque comme un vrai : sinon, « bloqué après 5 essais » contre « jamais bloqué » révélerait quels comptes existent (même raison que le corps identique en D18).
- **Journal :** chaque échec écrit une ligne `[connexion] échec compte=<id ou inconnu> réseau=<IP tronquée> échecs compte=n/5, échecs ip=m/20`, avec `-> compte bloqué` ou `-> ip bloquée` au seuil. Ni le mot de passe tenté, ni l'e-mail tapé (un utilisateur tape parfois son mot de passe dans le champ e-mail), ni l'IP complète : elle est tronquée au réseau (/24 en IPv4, /48 en IPv6), parce que la règle du projet interdit les données personnelles dans les journaux. L'id du compte et le réseau suffisent pour enquêter. Proposition de l'agent, à valider par le groupe.

**Parce que :**
- 5 essais suffisent à un humain qui se trompe (faute de frappe, majuscule) ; un attaquant ne teste plus que 5 mots de passe par quart d'heure, soit 480 par jour et par compte, contre des millions sans limite.
- 15 minutes : assez long pour rendre une liste de mots de passe inutilisable, assez court pour qu'un vrai utilisateur bloqué attende plutôt que d'appeler le support.

**Écarté :**
- Blocage définitif jusqu'à intervention d'un admin : un attaquant bloquerait n'importe quel compte pour toujours avec 5 requêtes.
- Délai croissant (1 s, 2 s, 4 s…) : plus fin, mais plus difficile à expliquer et à tester ; le blocage fixe répond à l'énoncé.
- Un CAPTCHA après 3 échecs : il faudrait un front et un service tiers.

**Vérifié** (`test/brute-force.test.ts`, 7 tests, horloge injectée : aucun test n'attend 15 vraies minutes) : 5 × 401 puis 429 `LOGIN_LOCKED` et `Retry-After: 900` ; bon mot de passe 10 min plus tard → 429, `Retry-After: 300`, aucun jeton ; 15 min plus tard → 201 ; une réussite remet le compteur à zéro ; des échecs étalés sur plus de 15 minutes ne bloquent pas ; un e-mail inconnu se bloque pareil ; 5 lignes de journal, la 5e « échecs=5/5 -> compte bloqué », aucune ne contient le mot de passe ni l'e-mail tapés.

**Sabotage** (sur une copie de sauvegarde) : retirer le contrôle du blocage (alors `guard.assertAllowed(account)`, aujourd'hui dans `guard.attempt`). Résultat : exactement 3 tests rouges, ceux qui attendent le 429 (le 6e appel, le bon mot de passe pendant le blocage, l'e-mail inconnu). Les autres restent verts : le compteur continue de compter, seul le refus a disparu.

**Limites assumées :**
- **Déni de service ciblé :** n'importe qui peut bloquer le compte d'un autre 15 minutes avec 5 mauvais mots de passe. C'est le prix d'un blocage par compte ; le blocage reste court, et le journal montre d'où viennent les essais.
- Compteurs en mémoire du processus, comme le limiteur (D10) : un redémarrage les remet à zéro, et plusieurs serveurs ont chacun les leurs. En production : Redis, ou une table.
- La mémoire est bornée à 100 000 comptes suivis : au-delà, les plus anciens sont oubliés. Un attaquant qui essaie 100 000 e-mails différents peut faire oublier le compteur d'un compte. La limite par IP (D28) rend cela coûteux.
- L'adresse IP est une donnée personnelle (RGPD) : le journal n'en garde que le réseau tronqué ; les compteurs, en mémoire, gardent l'adresse complète le temps de la fenêtre.

**Revue de code de la PR #19 (corrections avant fusion) :**
- **Des requêtes parallèles passaient toutes** : le blocage était contrôlé avant deux `await` (lecture SQL, Argon2) et l'échec compté après ; 500 requêtes simultanées voyaient toutes un compteur vide. `guard.attempt` contrôle et compte l'essai **dans le même tour de boucle**, avant le premier `await` ; une réussite rend ensuite le point pris à l'IP (`undo`) et remet le compte à zéro. Testé : 20 essais en parallèle → exactement 5 × 401 et 15 × 429. Sabotage : remettre une attente entre le contrôle et le comptage fait échouer exactement ce test.
- **`X-Forwarded-For` contournable et journal falsifiable** : voir D28 (dernière entrée, IP valide seulement). Testé ; sabotage : relire la première entrée fait échouer exactement le test « X-Forwarded-For forgé ».
- **Un échec tardif pouvait lever un blocage** quand la fenêtre de comptage repartait (si le blocage dure plus que la fenêtre) : le blocage en cours est conservé. Testé sur le compteur seul (blocage de 30 min, fenêtre de 15).
- **IP complète dans le journal** contraire à la règle du projet : tronquée au réseau (`truncateIp`, testé).

## D28 – Compter par compte, par IP, ou les deux (bloc 2, étape 6)
**Question de l'énoncé : comptez-vous les échecs par compte, par adresse IP, ou les deux ?**

**Choix (groupe) :** **les deux**, chacun arrête une attaque que l'autre laisse passer.

| Compteur | Seuil | Attaque arrêtée | Ce qu'il ne voit pas |
|---|---|---|---|
| par compte (e-mail tapé) | 5 échecs / 15 min | **force brute** : beaucoup de mots de passe sur **un** compte, même depuis 1 000 IP différentes (réseau de machines infectées) | 4 essais sur chacun de 10 000 comptes |
| par IP | 20 échecs / 15 min, tous comptes confondus | **pulvérisation** : un mot de passe courant (`motdepasse123`) essayé sur **beaucoup** de comptes, moins de 5 fois chacun | un attaquant qui change d'IP à chaque essai |

- Un appel est refusé si le compte **ou** l'IP est bloqué ; `Retry-After` donne la plus longue des deux attentes.
- Une connexion réussie remet à zéro le compteur du **compte**, pas celui de l'**IP** : sinon un attaquant intercalerait une connexion à son propre compte toutes les 19 tentatives pour ne jamais être bloqué.
- L'IP est lue comme pour le limiteur du TP 1 (`clientKey`, D10) : `X-Forwarded-For` seulement si `TRUST_PROXY=true`, sinon l'adresse de la connexion. **Corrigé en revue :** la première version prenait la **première** entrée de l'en-tête, celle que le client écrit lui-même ; un proxy courant (nginx `$proxy_add_x_forwarded_for`) **ajoute** l'IP réelle à la fin au lieu de remplacer l'en-tête, donc l'attaquant s'inventait une IP neuve à chaque essai. On prend maintenant la **dernière** entrée (ajoutée par notre proxy), et seulement si c'est une IP valide (`isIP`) : du texte à la place d'une IP ne peut plus falsifier le journal ni créer une clé neuve. Cela vaut aussi pour le limiteur du TP 1, qui utilise la même fonction. Hypothèse : un seul proxy de confiance devant l'API.
- Seuil IP plus haut (20) : plusieurs personnes peuvent partager une IP (wifi d'un campus, d'une entreprise), et chacune a droit à ses fautes de frappe.

**Écarté :**
- Par compte seulement : laisse passer la pulvérisation, l'attaque la plus courante sur les sites grand public.
- Par IP seulement : un réseau de machines infectées a des milliers d'IP, et un campus derrière une seule IP serait bloqué pour une personne.
- Par couple (compte, IP) : l'attaquant change d'IP et repart à zéro sur le même compte.

**Vérifié** (`test/brute-force.test.ts`, 4 tests de plus, 101 au total) : 20 échecs depuis une IP sur 20 comptes différents → le 21e appel est refusé (429, `Retry-After: 900`) **même sur le bon compte avec le bon mot de passe** ; une autre IP n'est pas touchée ; 5 échecs sur un compte depuis 5 IP différentes → le compte est bloqué pour une 6e IP ; se connecter à son propre compte au 19e échec ne remet pas le compteur de l'IP à zéro.

**Sabotage** (sur une copie de sauvegarde) : ignorer le blocage par IP (alors dans `assertAllowed`, aujourd'hui dans `attempt`). Résultat : exactement 2 tests rouges, « le 21e appel est bloqué » et « ne remet pas le compteur de l'IP à zéro ». Les 2 autres tests de la section restent verts, et c'est attendu : l'un vérifie qu'une autre IP **n'est pas** bloquée, l'autre que le blocage par **compte** tient.

**Limites assumées :**
- Derrière un proxy, `TRUST_PROXY=true` est indispensable : sinon toutes les requêtes ont l'IP du proxy, et 20 fautes de frappe de 20 personnes bloquent tout le monde.
- Un attaquant qui dispose de milliers d'IP et essaie 4 mots de passe par compte passe sous les deux seuils. Il teste alors 4 mots de passe par compte et par quart d'heure : c'est lent, et c'est pour cela que D15 impose 12 caractères au moins.

## D29 – La limite du TP 1 suffit-elle pour la connexion ? (bloc 2, étape 6)
**Question de l'énoncé : votre limite du TP 1 (étape 6) suffit-elle pour cette route ?**

**Réponse : non.** Elle reste en place, devant toutes les routes, mais elle ne répond pas à la même question.

| | Limite du TP 1 (D10) | Anti force brute (D27, D28) |
|---|---|---|
| Ce qu'elle compte | **toutes** les requêtes d'une IP, réussies ou non | les **échecs** de connexion |
| Clé | l'IP | le compte **et** l'IP |
| Seuil | 60 en rafale, puis 1 par seconde | 5 par compte, 20 par IP, en 15 minutes |
| Mots de passe testables sur un compte, par jour, depuis une IP | environ **86 000** (3 600 par heure × 24) | **480** (5 par quart d'heure) |
| Depuis 1 000 IP | 86 millions | toujours **480** : le compteur suit le compte |
| Pendant le blocage, le bon mot de passe | accepté dès qu'un jeton se libère | **refusé** |

**Parce que :**
- Elle protège le **serveur** (débit), pas le **compte** : un attaquant patient reste sous 1 requête par seconde et teste 86 000 mots de passe par jour sans jamais voir un 429.
- Elle compte les requêtes, pas les échecs : un utilisateur qui recharge la page consomme autant qu'un attaquant, et un attaquant avec beaucoup d'IP n'est jamais freiné.
- La resserrer pour toutes les routes (par exemple 5 par quart d'heure) rendrait l'API inutilisable ; un seuil propre à la connexion ne gêne que les mots de passe faux.

**Écarté :** une deuxième instance du limiteur du TP 1 montée sur `/v1/tokens` seulement, avec un seuil bas. Elle compterait aussi les connexions réussies, ne suivrait que l'IP (pas le compte), et laisserait passer le bon mot de passe pendant le blocage.

**Vérifié** (`test/brute-force.test.ts`, 102 tests au total) : avec les réglages de production du limiteur (60 en rafale, 1/s) et la même horloge, 61 essais sur un compte donnent 5 × `401`, puis 55 × `LOGIN_LOCKED`, puis `RATE_LIMITED` au 61e seulement. Sans le blocage du compte, les 60 premiers mots de passe auraient été vérifiés.

**Preuve de l'étape 6** (`preuves/bloc2/etape-6/`, API redémarrée juste avant pour partir de compteurs vides, journal capturé dans un fichier) : sur un compte de preuve au mot de passe jetable, 6 appels avec un mauvais mot de passe → 5 × 401 `INVALID_CREDENTIALS`, puis 429 `LOGIN_LOCKED` avec `Retry-After: 900` ; le **bon** mot de passe juste après → 429. Le journal du serveur contient exactement 5 lignes `[connexion] échec` (le 6e appel est refusé avant toute vérification), la 5e marquée « compte bloqué » ; 0 ligne contient un mot de passe tenté ou l'e-mail tapé, alors que la même recherche dans le script qui les envoie trouve 5 lignes (témoin positif). **Limite :** la preuve montre le blocage par compte ; le blocage par IP (pulvérisation sur 20 comptes) est prouvé par les tests, pas par une capture. **Erreurs corrigées pendant la capture :** une apostrophe dans `${LOG:?… l'API}` cassait la syntaxe du script ; le témoin cherchait dans `$0` après un `cd` et affichait un nombre vide, il utilise maintenant le chemin absolu du script.

## D30 – Les champs que le client peut envoyer, route par route (bloc 2, étape 7)
**Question de l'énoncé : pour chaque route d'écriture, quels champs le client peut-il envoyer ?**

**Choix :** une **liste blanche par route**, écrite dans le contrat : chaque corps de requête est en `additionalProperties: false`. Tout champ hors liste est refusé en **422** `VALIDATION_FAILED`, avec le nom du champ et « champ inconnu », et rien n'est créé ni modifié (choix du groupe : refuser plutôt qu'ignorer en silence).

| Route d'écriture | Champs acceptés | Exemples refusés en 422 |
|---|---|---|
| `POST /v1/users` (inscription) | `email`, `password`, `firstName`, `phone` | `role`, `id`, `createdAt` |
| `PATCH /v1/users/{id}` (nouvelle, 2.3.0) | `firstName`, `phone` (au moins un) | `role`, `email`, `password`, `id`, `createdAt` |
| `POST /v1/tokens` (connexion) | `email`, `password` | `role`, `expiresIn` |
| `POST /v1/orders` | `restaurantId`, `items[].dishId`, `items[].quantity`, `promoCode` (optionnel) | `userId`, `price`, `totalCents`, `discountCents`, `status`, `items[].unitPriceCents` |
| `PATCH /v1/orders/{id}` (livreur) | `status` | `courierId`, `totalCents` |
| `POST /v1/orders/{id}/payments` | `method` (+ en-tête `Idempotency-Key`) | `amountCents`, `currency`, `status` |

**Modifier son profil :** la route manquait ; l'énoncé la teste avec `"role": "admin"`. `PATCH /v1/users/{id}`, même chemin que la lecture : son propre profil seulement, **admin compris** (un autre id → 404, comme D24). Seuls le prénom et le téléphone : changer d'e-mail ou de mot de passe demande une vérification (lien envoyé, ancien mot de passe), hors du périmètre de l'étape. Une seule instruction SQL, `UPDATE … WHERE id = $id AND id = $moi` : la ligne modifiée est toujours celle du jeton.

**Parce que :**
- **Deux barrières indépendantes.** Le contrat refuse le champ avant le handler, et le handler ne lit que les champs qu'il attend : pas de `{ ...body }` envoyé à la base (c'est la faille du cas 6, `insert({ ...req.body })`). Un oubli dans l'une ne suffit pas à ouvrir la faille (voir le sabotage A).
- **Refuser plutôt qu'ignorer :** le client apprend que son champ n'existe pas. Un champ ignoré en silence cache aussi une faute de frappe (`promocode` au lieu de `promoCode` : commande passée sans la remise, sans erreur).
- Le contrat le disait déjà pour toutes les routes du TP 1 (astuce de l'énoncé) : l'étape ajoute la route manquante et vérifie chaque liste.

**Écarté :**
- **Ignorer les champs inconnus** (`removeAdditional` d'Ajv) : la commande serait créée au prix du serveur (201), ce qui colle mot pour mot à « le prix envoyé est ignoré », mais les fautes de frappe passeraient sans erreur.
- **Une liste noire** (`role`, `price`…) : le prochain champ sensible ajouté en base serait ouvert tant qu'on n'y pense pas.
- **`PATCH /v1/users/me`** : rien à viser chez un autre, mais un chemin différent de la lecture ; le filtre sur le jeton donne la même garantie.

**Vérifié** (`test/fields.test.ts`) : prénom et téléphone modifiés → 200 et la base suit ; un seul champ (prénom, puis téléphone) → lui seul change ; `{"firstName": "Pirate", "role": "admin"}` → 422 sur `role`, rôle **et** prénom inchangés en base ; `email`, `password`, `id`, `createdAt` → 422, ligne inchangée ; `{}` → 422 « au moins 1 champ requis » ; le profil d'un autre, par un client puis par un admin → 404, profil inchangé ; un livreur modifie le sien → 200.
**Sabotages** (copies de sauvegarde, restaurées) : A, retirer `additionalProperties: false` de `UpdateUserRequest` → exactement les 5 tests « 422 » tombent ; le rôle reste pourtant `client` en base (seconde barrière : le handler ne lit pas `role`). B, retirer `AND id = $moi` de la requête → exactement le test « le profil d'un autre » tombe.

**Limites :** un nouveau champ ajouté au schéma d'une requête est accepté dès qu'il est dans le contrat : la relecture du contrat en PR est le contrôle. Le téléphone n'est pas vérifié (pas de SMS de confirmation), et il ne se relit pas : la réponse est le profil public (`User`), qui ne contient jamais le téléphone (D24 et étape 5 du bloc 1 : e-mail, téléphone et mot de passe ne sortent par aucune route). Une application qui veut afficher le numéro enregistré le garde de son côté.

**Revue de code de la PR #22 (corrections avant fusion, remarques mineures seulement) :** la 2.3.0 se disait « additif » alors que la limite de 50 lignes est une restriction : l'historique le dit maintenant (« additif, sauf une restriction assumée », D31). Le message de `minProperties` ne valait que pour une modification : il devient générique (« au moins 1 champ requis »). Le test « un seul champ » ne vérifiait pas que ce champ changeait : il le vérifie, dans les deux sens. Le téléphone non relu est documenté ci-dessus.

## D31 – Les valeurs permises, champ par champ (bloc 2, étape 7)
**Question de l'énoncé : pour chaque champ, quelles valeurs sont permises ?**

**Choix :** chaque champ porte ses bornes **dans le contrat** (type exact, format, motif, minimum, maximum, liste de valeurs). Ajv les vérifie avant le handler, sans conversion de type sur les corps (`"2"` n'est pas `2`). Hors bornes : **422** `VALIDATION_FAILED`, avec le champ et ce qu'il faut corriger, en français.

| Champ | Valeurs permises | Exemple refusé |
|---|---|---|
| `items[].quantity` | entier de 1 à 99 | `-1`, `0`, `100`, `1.5`, `"2"` |
| `items` | 1 à **50** lignes (nouveau, 2.3.0), un plat différent par ligne (doublon → 422 `DUPLICATE_DISH`) | `[]`, 51 lignes |
| `items[].dishId`, `restaurantId` | UUID ; le plat doit exister (422 `DISH_NOT_FOUND`) et appartenir au restaurant (422 `DISH_NOT_IN_RESTAURANT`) | `"1 OR 1=1"` |
| `promoCode` | `^[A-Z0-9]{3,20}$` | `bienvenue10` |
| `status` (livreur) | `delivered` seulement ; le passage doit partir de `paid` (sinon 409) | `teleported`, `cancelled` |
| `method` (paiement) | `card` | `cash`, `CARD` |
| `firstName` | 1 à 50 caractères, au moins un visible, aucun caractère de contrôle | `""`, `"   "`, 51 caractères, un NUL |
| `phone` | E.164 : `^\+[1-9][0-9]{6,14}$` | `0611223344` |
| `email` (inscription, connexion) | format e-mail, 254 caractères au plus, mis en minuscules | `pas-un-email` |
| `password` | 12 à 128 caractères | 11 caractères |

**La limite de 50 lignes** (choix du groupe) : sans elle, une commande de 100 000 lignes passait le contrat, puis une requête SQL `IN (...)` géante et autant d'insertions. 50 plats différents, chacun jusqu'à 99 exemplaires, couvrent toute commande de repas. C'est la seule **restriction** de la 2.3.0 : une requête jusque-là acceptée est refusée. Assumée, car aucune application n'envoie une telle commande, et le contrat le dit dans son historique.

**Parce que :**
- Une seule source pour les bornes : le contrat les documente pour le front et les impose au serveur. Pas de `if (quantity < 0)` dispersés, à oublier sur la prochaine route.
- Les vérifications qui demandent la base (le plat existe, il est de ce restaurant, la transition de statut) restent dans le handler, avec un code d'erreur dédié.

**Écarté :** convertir les types (`coerceTypes`) sur les corps : `"2"` deviendrait `2` et `"abc"` une erreur ailleurs ; un client doit envoyer le bon type (la conversion reste réservée à la query string, toujours du texte).

**Vérifié** (`test/fields.test.ts`) : quantités `-1`, `0`, `100`, `1.5`, `"2"` → 422 sur `items.0.quantity`, aucune commande en base ; 50 lignes → 201 (total 50 × 1 €) ; 51 lignes → 422 « au plus 50 éléments autorisés », aucune commande ; statut `teleported` → 422 « valeur autorisée : delivered », statut resté `paid` ; `cash`, `CARD` → 422 ; code promo en minuscules, restaurant non UUID, liste vide → 422 ; prénom vide, en espaces, trop long, avec NUL, téléphone hors E.164 → 422, profil inchangé.
**Sabotage** (copie de sauvegarde, restaurée) : retirer `maxItems: 50` du contrat → exactement le test « 50 lignes : acceptée ; 51 lignes : 422 » tombe.

**Limites :** les bornes ne disent rien du sens (un prénom « aaaa » est valide). Un nombre très grand (`1e308`) est refusé par `maximum`, mais un corps JSON de plusieurs mégaoctets est lu avant d'être refusé : aucune limite de taille de corps dans notre code, seulement celle de `Bun.serve` par défaut (`maxRequestBodySize`, 128 Mo d'après la documentation de Bun, non mesuré ici). À resserrer si l'API est exposée.

## D32 – Ce que le serveur calcule et ne reçoit jamais (bloc 2, étape 7)
**Question de l'énoncé : qu'est-ce qui doit être calculé par le serveur et jamais reçu du client ?**

**Réponse :** tout ce qui touche à **l'identité**, à **l'argent** et à **l'état** d'une ressource. Aucun de ces champs n'existe dans un corps de requête du contrat : envoyé, il est refusé en 422 (D30) ; et le code ne le lit nulle part dans la requête.

| Donnée | D'où elle vient |
|---|---|
| `id` (utilisateur, commande, paiement) | PostgreSQL, `uuidv7()` |
| `createdAt` | PostgreSQL, `now()` |
| `userId` d'une commande | le jeton (D22) |
| `role` | `'client'` à l'inscription ; seul un accès direct à la base le change |
| `status` d'une commande | `pending` à la création, `paid` par le paiement, `delivered` par le livreur (D26) |
| `courierId` | la base (affectation hors API) |
| `items[].unitPriceCents`, `name` | la table `dishes`, **au moment de la commande**, copiés dans la ligne |
| `totalCents`, `discountCents`, `currency` | calculés à partir des prix en base et de la règle du code promo (D11) |
| `amountCents`, `currency`, `status` d'un paiement | la commande payée |
| `expiresIn`, `exp` du jeton | la configuration du serveur (D19) |

**Parce que :** un prix ou un rôle reçu du client est une valeur que le client choisit (`"prix": 0`, `"tarif": "agent"`, cas 6). Masquer un champ dans l'application ne protège rien : n'importe qui peut envoyer la requête à la main. Le prix est **copié** dans la commande : un changement de carte ensuite ne change pas une commande déjà passée ni son paiement.

**Vérifié** (`test/fields.test.ts`) : une commande avec `price`, `totalCents`, `discountCents`, `status`, `userId` ou `currency` → 422 « champ inconnu » sur ce champ, aucune commande en base ; `unitPriceCents` dans une ligne → 422 ; une commande normale → total 24,50 € calculé depuis la base, statut `pending`, `userId` du jeton, prix unitaires de la base ; après une baisse des prix du restaurant à 0,01 €, la commande vaut toujours 24,50 € ; un paiement avec `amountCents: 1` → 422, sans lui → montant égal au total de la commande.
**Sabotage** (copie de sauvegarde, restaurée) : retirer `additionalProperties: false` de `CreateOrderRequest` → exactement 7 tests tombent : les 6 « commande avec … : 422 » et celui de l'étape 4 « userId dans le corps est refusé », qui repose sur la même liste blanche.

**Limites :** `courierId` n'a pas de route d'affectation : il n'est posé que par le seed. Les montants ne sont pas recalculés si une règle de remise change après coup (voulu : la commande garde le prix convenu).

**Preuve de l'étape 7** (`preuves/bloc2/etape-7/`, base de démo, les quatre requêtes de l'énoncé avec l'état de la base avant et après chacune) :
- A. `client1` envoie `{"firstName": "Pirate", "role": "admin"}` sur son profil → 422 `role` « champ inconnu » ; en base : « client, prénom Hugo » avant et après.
- B. Une quantité `-3` → 422 `items.0.quantity` « doit être supérieur ou égal à 1 » ; nombre de commandes inchangé.
- C. Une commande avec `"price": 0, "totalCents": 0` → 422 sur les deux champs, nombre de commandes inchangé ; C2, la même sans ces champs → 201, total 1 480 centimes = 2 × 740, le prix du plat en base.
- D. Le livreur de la commande envoie `"status": "teleported"` → 422 « valeur autorisée : delivered » ; statut `paid` avant et après.

**Limite de la preuve :** C2 crée une vraie commande dans la base de démo à chaque exécution du script (une par exécution).

## D33 – Comment la requête de recherche est construite (bloc 2, étape 8)
**Question de l'énoncé : comment votre code construit-il la requête envoyée à la base ?**

**Réponse :** avec un **gabarit étiqueté de `Bun.sql`** (`sql\`...\``), jamais en collant du texte. Le texte de la requête est fixe ; ce que le client envoie n'y entre que comme **paramètre**. La ligne qui construit la requête, `apps/api/src/routes/restaurants.ts:40`, dans `GET /v1/restaurants?q=` (contrat 2.4.0) :

```ts
      const rows: RestaurantRow[] = await sql`
        SELECT id, name FROM restaurants
        WHERE name ILIKE ${containsPattern(q)}
        ORDER BY name, id
        LIMIT 20`;
```

`${containsPattern(q)}` n'est **pas** une interpolation de chaîne : la fonction `sql` reçoit séparément les morceaux fixes et les valeurs. Bun envoie à PostgreSQL le texte `... WHERE name ILIKE $1 ...`, puis la valeur de `$1` à part (protocole étendu : requête préparée, puis valeurs). PostgreSQL a déjà analysé la requête quand il reçoit la valeur : `' OR '1'='1` est cherché comme un nom de restaurant, il ne peut pas devenir du SQL.

**Ce que fait la route (choix du groupe) :**
- privée, `x-roles: [client, courier, admin]` ; `q` obligatoire, 2 à 50 caractères, aucun caractère de contrôle (borne du contrat) ;
- recherche « contient », insensible à la casse (`ILIKE`) ; les accents comptent (pas d'`unaccent`) ;
- 20 résultats au plus, triés par nom puis id ; réponse `{ "data": [{ "id", "name" }] }`, liste vide si rien ne correspond. Pas de `nextCursor` : une recherche de 2 caractères qui trouve plus de 20 restaurants demande d'affiner, pas de paginer.

**`q` invalide : 400 `INVALID_PARAMETER`, pas 422.** La consigne de départ disait 422 ; c'est une erreur de consigne, pas un choix du groupe (qui fixait seulement 2 à 50 caractères). `q` est un **paramètre** de la requête : comme `limit=101` (D6, D7), il est refusé en 400 par le validateur dérivé du contrat. 422 reste réservé aux **corps** lisibles mais refusés. Obtenir 422 aurait demandé un `if` dans la route qui doublonne la borne du contrat.

**`%`, `_` et `\` échappés côté serveur** (`containsPattern`, ligne 25 du même fichier). Dans un motif `LIKE`, `%` veut dire « n'importe quelle suite » et `_` « n'importe quel caractère » ; `\` est le caractère d'échappement par défaut de PostgreSQL. Sans échappement, `?q=%%` ne serait pas une injection SQL (la valeur reste un paramètre), mais il renverrait toute la table : le client choisirait le motif au lieu du texte cherché. On préfixe ces trois caractères d'un `\` avant d'entourer `q` de `%...%`.

**Révisé :** D14 prévoyait la recherche ouverte sans jeton. Le groupe l'a fermée (privée par défaut, comme le reste du bloc 2) : un annuaire public des restaurants n'est demandé par aucune étape.

**Écarté :**
- Concaténer (`"... ILIKE '%" + q + "%'"`) ou `sql.unsafe(...)` : c'est l'injection du cours. Le garde-fou de D34 le refuse.
- Nettoyer `q` (retirer les apostrophes, liste noire de mots) : on ne peut pas énumérer tout ce qui est dangereux, et on abîme des noms légitimes (`L'Ardoise`). Le paramètre rend l'apostrophe inoffensive sans la retirer.
- `position(lower(q) IN lower(name)) > 0` (pas de jokers à échapper) : correct aussi, mais `ILIKE` est la forme que tout le monde lit, et celle qu'un index trigramme saura servir plus tard.
- Recherche plein texte (`tsvector`) : trouve des mots entiers, pas `piz` dans « Pizza ».

**Vérifié** (`test/search.test.ts`, 11 tests, sur 8 restaurants dont 3 pizzerias et des noms contenant `%`, `_` et `\`) :
- `?q=piz` → exactement les 3 pizzerias, triées par nom, clés `id` et `name` seulement ; `PIZ` et `pIz` → les mêmes ;
- `?q=' OR '1'='1` → 200 et `{"data": []}` ; témoin : la table a bien 8 restaurants et `sushi` en trouve 1 ;
- `?q=x'; DROP TABLE restaurants; --` → 0 résultat, la table a toujours 8 lignes ;
- `?q=%%` et `?q=__` → 0 résultat ; témoins : `0%` trouve « 100% Bio », `r_` trouve « Bar_Tabac », `k\S` trouve « Back\Slash » ;
- 25 pizzerias de plus → 20 résultats ;
- `q` absent, d'un caractère ou de 51 → 400 `INVALID_PARAMETER` sur `q` (témoin : 2 et 50 caractères acceptés) ; un `q` contenant un caractère NUL → 400, jamais 500 ;
- sans jeton → 401 ; livreur et admin → 200.

**Sabotages** (sur une copie de sauvegarde, restaurée ensuite) :
- retirer `%` de l'échappement (`/[\\_]/g`) : exactement 1 test rouge, « ?q=%% ne renvoie pas toute la table : % est un caractère ordinaire ». Les autres restent verts, et c'est attendu : `_` et `\` sont toujours échappés, et aucune valeur n'entre dans le texte SQL ;
- remplacer le gabarit par `sql.unsafe("... ILIKE '" + containsPattern(q) + "' ...")` (la vraie injection) : 3 tests rouges, le garde-fou de D34 et deux tests de ce fichier : `' OR '1'='1` renvoie alors **les 8 restaurants**, et la tentative de `DROP TABLE` répond 500 (la requête collée devient invalide). La table de test était intacte ensuite (suite complète verte).

**Limites assumées :**
- Aucun index sur `restaurants.name` : `ILIKE '%piz%'` parcourt toute la table. Avec 20 restaurants c'est sans effet ; avec des milliers, il faudrait un index trigramme (`pg_trgm`, extension et migration non décidées, donc pas ajoutées).
- Recherche sur le nom seulement : `piz` trouve « Pizza Napoli », pas « Trattoria Roma », qui sert pourtant des pizzas. Le seed n'a qu'une pizzeria par son nom.
- Sensible aux accents : `creperie` ne trouve pas « La Crêperie Bretonne ».
- Le tri par nom dépend de la collation de la base (majuscules et minuscules mêlées).

## D34 – Du SQL brut dans le projet ? (bloc 2, étape 8)
**Question de l'énoncé : si vous utilisez un ORM, y a-t-il du SQL brut quelque part dans votre projet ?**

**Réponse : oui, partout, et c'est voulu.** Prisma ne sert qu'au schéma et aux migrations (D3) : le client Prisma n'est pas installé, **toutes** les requêtes de l'API sont du SQL écrit à la main. La question devient donc : ce SQL est-il construit en collant du texte ? Inventaire fait par recherche (`grep` de `sql\``, `unsafe`, `SELECT|INSERT|UPDATE|DELETE`, `psql`) sur tout le dépôt :

| Où | Forme | Entrée client dedans ? | Verdict |
|---|---|---|---|
| `apps/api/src/routes/*.ts` (commandes, paiements, profil, inscription, connexion, admin, recherche) | gabarits étiquetés `sql\`...\`` ; listes par `sql(valeurs)` ; morceaux conditionnels par `sql\`AND ...\`` imbriqués | oui, toujours en **paramètre** | sûr |
| `apps/api/db/seed.ts` | `sql.unsafe(script)` : exécute `db/seed.sql`, un fichier du dépôt ; le reste en gabarits étiquetés | non (fichier commité, lancé à la main, refusé hors `localhost`) | sûr, seule exception tolérée par le garde-fou |
| `apps/api/db/seed.sql`, `apps/api/prisma/migrations/*/migration.sql` | SQL statique (Prisma et `CHECK` écrits à la main) | non | sûr |
| `apps/api/test/setup.ts` | `admin.unsafe(\`CREATE DATABASE "${dbName}"\`)` | non : le nom vient de `TEST_DATABASE_URL`, refusé s'il ne finit pas par `_test` ou si l'hôte n'est pas local | toléré, hors `src` ; non modifié (les refus de `setup.ts` ne se touchent pas) |
| `apps/api/test/*.ts` | gabarits étiquetés | données de test | sûr |
| `preuves/**/*.sh` (TP 1 étapes 0, 3 à 8 ; bloc 2 étapes 1, 4, 5) | `psql -c "... WHERE id = '$ORDER'"` : **texte collé** par le shell | non : identifiants lus dans la base ou générés par le script lui-même | collage réel, mais hors API, sans entrée extérieure (limite ci-dessous) |

`CREATE DATABASE` ne peut pas recevoir le nom de la base en paramètre (PostgreSQL n'accepte des paramètres que pour des **valeurs**, pas pour des identifiants) : c'est pour cela que `setup.ts` passe par `unsafe`, avec un nom contrôlé avant.

**Garde-fou automatique** (`test/no-raw-sql.test.ts`) : le test lit tous les fichiers `.ts` de `apps/api/src`, `apps/api/db` et `apps/api/scripts` avec l'analyseur de TypeScript (déjà installé pour `tsc` : aucune dépendance ajoutée) et échoue sur trois formes :
1. un appel `.unsafe(...)`, sauf l'exception listée (`db/seed.ts`, **exactement une fois** : une seconde occurrence échoue, et si elle disparaît, le test demande de retirer l'exception) ;
2. un gabarit **non étiqueté** (`` `SELECT ... ${x}` ``) qui contient un mot-clé SQL et une valeur insérée ;
3. une concaténation `+` dont un morceau est un texte contenant `SELECT`, `INSERT`, `UPDATE` ou `DELETE`.
Un gabarit étiqueté `sql\`...\`` est accepté : chaque `${...}` y devient un paramètre.

**Parce que :** l'analyseur lit la structure du code, pas des lignes de texte : il sait qu'un gabarit est étiqueté même s'il en contient d'autres (`sql\`... ${admin ? sql\`\` : sql\`AND id = ${moi}\`}\``), ce qu'une expression régulière ligne par ligne confond. Un test qui tourne à chaque `bun run test` et en CI vaut mieux qu'une relecture : on n'oublie pas de le lancer.

**Écarté :**
- Une règle de lint (Biome n'a pas de règle « SQL collé » ; en écrire une demanderait un plugin) ;
- Une expression régulière sur le texte des fichiers : elle découpe mal les gabarits imbriqués de `users.ts` et `orders.ts` (une apostrophe inverse ouvre-t-elle ou ferme-t-elle un gabarit ?), donc fausses alertes ou oublis selon l'écriture ;
- Scanner aussi `test/` : `setup.ts` y a son `unsafe` légitime et les tests fabriquent volontairement du code dangereux (le témoin ci-dessous).

**Vérifié :**
- **Témoin positif** (premier test du fichier) : sur un extrait de code contenant `sql.unsafe("SELECT ... '" + q + "'")`, `` `SELECT ... '${q}'` `` `"DELETE ... " + id`, et `query += "SELECT ..."` suivi de `sql["unsafe"](query)` (ajouté après la revue de la PR #23), le détecteur trouve les 6 problèmes attendus, à la bonne ligne ; sur des gabarits étiquetés (dont un imbriqué) et un message d'erreur `` `Statut actuel : ${status}` ``, il ne trouve rien ;
- sur le projet : 0 problème, et `db/seed.ts` compté exactement une fois.

**Sabotages** (sur une copie de sauvegarde de `src/routes/restaurants.ts`, restaurée ensuite) :
- ajouter dans la route une ligne jamais exécutée, `const debug = sql.unsafe("SELECT id FROM restaurants WHERE name = '" + q + "'")` : **exactement 1 test rouge**, « le code de l'API ne construit aucune requête SQL avec du texte », qui cite la ligne 38 deux fois (`.unsafe()` et concaténation). Les tests de comportement restent verts : la ligne n'est jamais exécutée. C'est le cas que seul ce garde-fou attrape ;
- faire de la vraie requête un `sql.unsafe` concaténé : ce test et deux tests de recherche tombent (voir D33).

**Revue de code de la PR #23 (corrections avant fusion, remarques mineures seulement) :** le contrat citait `q=%` comme exemple alors que `q` fait au moins 2 caractères : l'exemple devient `q=%%`. Le garde-fou calculait le dossier à lire depuis une URL (`Mes Projets` serait devenu `Mes%20Projets`, dossier introuvable) : il part de `import.meta.dir`. Il voit maintenant aussi `+=` et `sql["unsafe"](...)`, avec un cas de plus dans le témoin. Le script de preuve envoyait chaque recherche de la section C deux fois (nombre et noms pris dans deux réponses différentes) : une seule requête par valeur.

**Limites assumées (c'est une heuristique) :**
- Il ne suit pas les données : un texte SQL assemblé par `[...].join(" ")`, `String.concat`, `replace` ou dans une fonction d'un autre fichier, puis passé à un pilote autre que `Bun.sql`, n'est pas vu. Il ne voit que `.unsafe` (aussi écrit `sql["unsafe"]`) et le collage direct (`+`, `+=`, gabarit non étiqueté) **d'un texte qui contient SELECT, INSERT, UPDATE ou DELETE** : `query += q` sur une variable qui contient déjà du SQL n'est pas vu, ni un `.unsafe` récupéré par déstructuration (`const { unsafe } = sql`).
- Les mots-clés cherchés sont `SELECT`, `INSERT`, `UPDATE`, `DELETE` : un `DROP` ou un `WHERE` collés seuls passent. Un gabarit étiqueté par autre chose que `sql` (n'importe quelle fonction) est accepté.
- Un message d'erreur non étiqueté qui contiendrait par exemple « update » et une valeur serait signalé à tort : on le reformulerait.
- Les scripts de preuve collent des valeurs dans `psql -c` (tableau ci-dessus). Ces valeurs sont des UUID lus dans la base ou des constantes du script, et ces scripts ne tournent qu'en local ; ils ne sont pas couverts par le garde-fou (Bash, pas TypeScript). Les réécrire avec `psql -v` (variables `:'id'`) serait plus propre ; non fait, ces preuves sont figées.

**Preuve de l'étape 8** (`preuves/bloc2/etape-8/`, API sur la base de développement seedée, en lecture seule ; `API=http://localhost:3101 bash preuves/bloc2/etape-8/capturer.sh`) : avec le jeton de `client1`, `?q=piz` → 200 et « Pizza Napoli », la seule pizzeria du seed par son nom ; `?q=' OR '1'='1` (envoyé encodé, `q=%27+OR+%271%27%3d%271`) → 200 et `{"data": []}`, alors que la table compte 20 restaurants (témoin lu par `psql`) ; `%%`, `__`, `' OR '1'='1' --` et `x'; DROP TABLE restaurants; --` → 0 résultat, `PIZ` → 1, `%` seul → 400 ; 20 restaurants en base après ces recherches. **Ce que PostgreSQL a reçu** (lu dans `pg_stat_activity`, la dernière requête de l'API) : `SELECT id, name FROM restaurants WHERE name ILIKE $1 ORDER BY name, id LIMIT 20` : la valeur cherchée n'est pas dans le texte de la requête, seulement `$1`. Les lignes de code (requête et échappement) sont extraites du fichier par le script, pas recopiées ; 0 `.unsafe(` dans `apps/api/src` ; le garde-fou de D34 tourne : 2 tests verts. Images : `capture-1.png` (les deux recherches et leurs réponses), `capture-2.png` (jokers, requête reçue par PostgreSQL, lignes de code, garde-fou). **Limite :** `?q=%` d'un seul caractère est refusé par la longueur minimale avant d'arriver à la base ; c'est `?q=%%` qui montre que l'échappement fonctionne.

## D35 – Nos secrets, tous (bloc 2, étape 9)
**Question de l'énoncé : quels sont vos secrets ? Listez-les tous.**

**Réponse :** trois secrets, plus deux variables qui recopient l'un d'eux. Tous vivent dans `.env`, à la racine, ignoré par Git (`.gitignore`, ligne 2) et jamais commité (`git log --all -- .env` : 0 commit).

| Secret | Rôle | Où il vit | Qui le génère | S'il fuit |
|---|---|---|---|---|
| `JWT_SECRET` | Clé HMAC qui signe et vérifie les jetons (HS256, D17) | `.env`, lu par `src/index.ts` | Chaque poste, 32 octets aléatoires (D36) | N'importe qui signe un jeton valide, avec l'identité et le rôle de son choix (`admin` compris) : l'API entière est ouverte. Remède : changer la clé, tous les jetons émis deviennent invalides (au plus 15 minutes de reconnexion). |
| `DB_PASSWORD` | Mot de passe du rôle PostgreSQL `miamzy`, propriétaire de la base | `.env`, lu par `docker-compose.yml` à la création du volume | Chaque poste (D36) | Lecture et écriture de toute la base (e-mails, téléphones, hash) pour qui atteint le port 5434. Le port est publié sur toutes les interfaces de la machine : un voisin du même réseau wifi suffit. |
| `DATABASE_URL`, `TEST_DATABASE_URL` | Mêmes identifiants, sous forme d'URL (API, Prisma, seed, tests) | `.env` | Recopient `DB_PASSWORD` | Comme `DB_PASSWORD`. |
| `DEMO_PASSWORD` | Mot de passe des 4 comptes de démo, dont l'admin (D16) | `.env`, lu par `db/seed.ts` et `preuves/bloc2/lib.sh` (jamais affiché) | Chaque poste (D36) | Connexion en admin à l'API de ce poste. Les comptes de démo n'existent que dans une base locale seedée. |

**Valeurs écrites dans le dépôt, mais qui ne sont pas des secrets (assumé) :**

| Valeur | Où | Pourquoi ce n'est pas un secret |
|---|---|---|
| `ci_only_not_a_secret` | `.github/workflows/ci.yml` | Mot de passe d'un PostgreSQL de service créé pour un seul job de CI, joignable seulement depuis ce job, détruit avec lui, qui ne contient que les données des tests. Le connaître ne donne accès à rien. Un secret GitHub n'apporterait rien et cacherait une valeur qu'il faut pouvoir lire pour rejouer la CI. Le nom de la valeur le dit. Non modifié par cette étape. |
| `cle-de-test-uniquement-…` | `apps/api/test/helpers.ts` | Clé des tests : elle signe des jetons pour une base `*_test` vidée à chaque test. L'API réelle prend sa clé dans `.env` : un jeton signé avec la clé des tests y est refusé (401). |
| Mots de passe des comptes de test et de preuve | `apps/api/test/*.ts`, `preuves/bloc2/*/capturer.sh` et `captures.txt` | Comptes jetables, créés par le test ou le script sur une base locale (D16 : jamais `DEMO_PASSWORD` dans une capture). |
| Jetons JWT des captures | `preuves/bloc2/etape-2` et `etape-3` | Jetons de 15 minutes, expirés depuis. Celui de l'étape 2 est signé par la clé locale actuelle : il ne la révèle pas, et une clé de 32 octets aléatoires ne se retrouve pas par essais (2^256 possibilités). |
| `miamzy_dev` | Historique Git (`docker-compose.yml`, `.env.example`, `README.md`) | **C'était un secret** : le mot de passe de développement de la base, en valeur par défaut. Il est public pour toujours (historique). Il est donc **retiré** (ce commit) **et changé** sur chaque poste (procédure en D36). |

Hors du dépôt, et hors de cette liste : les identifiants GitHub de chacun (gestionnaire de `git`, `gh`). La CI n'utilise aucun secret GitHub (`permissions: contents: read`, `persist-credentials: false`, D12).

**Choix :**
- **Aucune valeur par défaut pour un secret.** `docker-compose.yml` passe de `${DB_PASSWORD:-miamzy_dev}` à `${DB_PASSWORD:?…}` : sans `DB_PASSWORD`, ou vide, Docker refuse avec « DB_PASSWORD manquant dans .env, lancez bun run setup:env ». L'API refusait déjà de démarrer sans `JWT_SECRET` (D17), le seed sans `DEMO_PASSWORD` (D16).
- **La clé de signature fait au moins 32 caractères**, sinon l'API refuse de démarrer (`parseJwtSecret`, `src/auth.ts`, reporté depuis D17 et D19). Le message d'erreur ne répète pas la clé refusée.
- **`.env.example` garde les clés, sans valeur pour les secrets.** `DATABASE_URL` et `TEST_DATABASE_URL` gardent leur forme, sans mot de passe (`postgres://miamzy:@localhost:5434/miamzy`) : on voit où il se place. Les réglages qui ne sont pas des secrets (`PORT`, limiteur, `TRUST_PROXY`, `JWT_TTL_SECONDS`) gardent leur valeur de développement : ils ne protègent rien, et un fichier sans valeur du tout obligerait chacun à les deviner.
- **L'historique n'est pas réécrit** (choix du groupe) : l'ancienne valeur est changée, elle ne sert donc plus à rien (astuce de l'énoncé).

**Parce que :**
- Une valeur par défaut est écrite dans le dépôt : elle est publique dès que le dépôt l'est, et toute base lancée sans `.env` la reçoit sans bruit. Un refus explicite coûte une commande à un nouveau membre ; un défaut connu ouvre toutes les bases créées sans y penser.
- HS256 n'est sûr qu'avec une clé longue : avec une clé courte, un seul jeton intercepté suffit pour la retrouver hors ligne, par essais, sans aucune limite de débit. 32 caractères est le plancher demandé par l'énoncé.

**Écarté :**
- **Réécrire l'historique** (`git filter-repo`) pour effacer `miamzy_dev` : tous les SHA changent, les PR empilées et les clones existants cassent, et les copies déjà faites (clones, forks, caches) gardent l'ancienne valeur. Changer la valeur protège ; l'effacer seulement ne protège pas.
- **Garder le défaut `miamzy_dev` « pour le confort »** : c'est exactement le secret dans le code que l'étape interdit.
- **Un secret GitHub pour la base de la CI** : voir le tableau, il ne protégerait rien.
- **Refuser une clé « pas assez aléatoire »** (trop peu de caractères différents, par exemple) : un tel contrôle se contourne et donne une fausse assurance. La clé est générée aléatoirement (D36) ; la longueur est le seul contrôle vérifiable au démarrage.

**Vérifié :**
- `docker compose config` sans `DB_PASSWORD`, puis avec `DB_PASSWORD` vide, sur une copie de `docker-compose.yml` hors du dépôt : code 1 et le message ci-dessus, dans les deux cas. Témoin : avec une valeur, elle est bien utilisée.
- `test/secrets.test.ts` (4 tests) : l'API lancée avec une clé de 31 caractères s'arrête avec le code 1 et « JWT_SECRET trop courte » ; sans clé, code 1 et « JWT_SECRET manquant » ; le message ne contient pas la clé refusée ; à la lecture, 31 caractères refusés et 32 acceptés (témoin).
- **Sabotage** (sur une copie de sauvegarde, restaurée ensuite) : retirer le contrôle de longueur. Résultat : exactement 3 tests rouges sur 4, ceux qui envoient une clé courte (l'API démarre et le test la coupe au bout de 3 secondes). « Sans clé » reste vert, c'est attendu : ce contrôle-là n'a pas été retiré.
- `.env` : ignoré (`git check-ignore -v .env` → `.gitignore:2:.env`), 0 fichier suivi, 0 commit qui l'a contenu.

**Limites assumées :**
- **La longueur ne prouve pas l'aléa** : 32 fois la lettre `a` passe le contrôle. Seule la génération (D36) garantit une clé aléatoire.
- `miamzy_dev` reste lisible dans l'historique. Il n'ouvre plus rien **une fois la rotation faite sur chaque poste** (D36) ; tant qu'elle n'est pas faite, une base existante l'accepte toujours (le volume garde le mot de passe de sa création).
- Les secrets sont en clair dans `.env` : quiconque lit les fichiers de la session (sauvegarde, logiciel malveillant, autre utilisateur avec accès) les lit.
- Le port 5434 est publié sur toutes les interfaces. **Proposition, non appliquée** (hors du changement approuvé pour `docker-compose.yml`) : `"127.0.0.1:5434:5432"`, pour que la base ne soit joignable que depuis la machine elle-même.
- Toute commande `docker compose` (y compris `db:down`) lit maintenant `DB_PASSWORD` : sans `.env`, elle s'arrête sur le même message.

## D36 – Où vivent les secrets et comment un nouveau membre les obtient (bloc 2, étape 9)
**Question de l'énoncé : où vivent-ils, et comment un nouveau membre du groupe les récupère-t-il ?**

**Réponse (choix du groupe) : il ne les récupère pas, il génère les siens.** Tout tourne en local (base Docker, API, seed, tests) : aucun secret n'est commun à deux postes, donc aucun n'a besoin d'être transmis.

| Où | Ce qui s'y trouve |
|---|---|
| `.env` à la racine (ignoré par Git, droits `600`) | Les trois secrets de D35, propres au poste. |
| `.env.example` (versionné) | Les mêmes clés, sans valeur pour les secrets. |
| Volume Docker `pgdata` | Le mot de passe du rôle `miamzy`, fixé **à la création du volume** : `POSTGRES_PASSWORD` n'est lu qu'à ce moment-là. |
| Intégration continue | Aucun secret (D35). |

**Arrivée d'un nouveau membre :**

```bash
bun install --frozen-lockfile
bun run setup:env    # crée .env, secrets tirés au hasard, rien n'est affiché
bun run db:up && bun run db:migrate && bun run db:seed
```

**Vous avez déjà une base** (nouveau worktree ou nouveau clone sur un poste où le serveur PostgreSQL du port 5434 tourne déjà) : son mot de passe est celui de la création du volume, un `DB_PASSWORD` tiré au hasard serait refusé. On reprend celui d'un `.env` existant, sans l'afficher :

```bash
bun run setup:env --db-password-from ../miamzy/.env   # chemin relatif : depuis la racine du dépôt
bun run db:migrate                                    # pas de db:up : le serveur tourne déjà
```

Seul `DB_PASSWORD` est repris (et placé dans les deux URL) ; `JWT_SECRET` et `DEMO_PASSWORD` sont tirés au hasard. Pour les tests d'un worktree, donner à `TEST_DATABASE_URL` une base `*_test` qui lui est propre.

**Le script** (`apps/api/scripts/setup-env.ts`, lancé par `bun run setup:env` à la racine) :
- lit `.env.example` et recopie chaque ligne telle quelle, sauf les secrets : `DB_PASSWORD` et `DEMO_PASSWORD` reçoivent 16 octets aléatoires (32 caractères hexadécimaux), `JWT_SECRET` 32 octets (64 caractères) ; `DB_PASSWORD` est placé dans `DATABASE_URL` et `TEST_DATABASE_URL` (par l'objet `URL`, pas par remplacement de texte) ;
- tire les octets avec `randomBytes` de `node:crypto`, le générateur cryptographique du système (et non `Math.random`, prévisible). L'hexadécimal n'a aucun caractère à échapper dans une URL ni dans un shell ;
- **refuse d'écraser un `.env` existant** : message « Refus : .env existe déjà… », code de sortie 1, fichier intact. Le refus est fait par le système au moment d'écrire (option `wx` : créer seulement), sans fenêtre entre « vérifier » et « écrire » ;
- crée `.env` lisible par son seul propriétaire (`600`) et n'affiche aucune valeur, seulement les noms et les longueurs ;
- s'arrête si `.env.example` ne déclare plus l'une des clés attendues, plutôt que d'écrire un `.env` incomplet ;
- ramène les fins de ligne Windows (CRLF) à LF, sinon un `\r` finirait dans les valeurs ;
- avec `--db-password-from <fichier>`, reprend `DB_PASSWORD` de ce fichier (guillemets retirés) ; s'arrête sans rien écrire si le fichier n'existe pas ou n'a pas de `DB_PASSWORD` avec une valeur, avec un message qui ne contient aucune valeur.

**Parce que :**
- Rien à transmettre, rien à fuir : pas de `.env` envoyé par messagerie, dont l'historique garde une copie hors de notre contrôle.
- Une fuite sur un poste n'expose que ce poste : chacun a sa base, sa clé de signature et ses comptes de démo.
- Aucune dépendance : `node:crypto` et `node:fs` sont fournis par Bun.

**Écarté :**
- **Partager un `.env` commun** (messagerie, Drive) : des copies qu'on ne sait plus retrouver, et un seul secret pour tous les postes.
- **Un gestionnaire de secrets d'équipe** (Bitwarden, 1Password, Vault) : utile pour un secret vraiment commun (base de production, clé d'API d'un prestataire). Nous n'en avons aucun. À reprendre le jour où il y en aura un.
- **Chiffrer `.env` dans le dépôt** (`sops`, `git-crypt`) : il faut quand même distribuer la clé de déchiffrement, avec un outil de plus à installer.
- **Écraser le `.env` existant** : les secrets en service seraient perdus, et la base, qui garde le mot de passe de sa création, ne l'accepterait plus.

**Rotation du mot de passe de la base (à faire sur chaque poste qui utilise encore `miamzy_dev`).** À lancer depuis la racine du dépôt, base démarrée (`bun run db:up`). Le nouveau mot de passe reste dans une variable du shell : il n'est jamais affiché, et il passe à `psql` par l'entrée standard (`printf` est une commande interne du shell, elle n'apparaît pas dans la liste des processus).

```bash
# 1. L'ancien mot de passe (lu dans .env) et le nouveau, jamais affichés
OLD_DB_PASSWORD=$(grep '^DB_PASSWORD=' .env | cut -d= -f2-)
NEW_DB_PASSWORD=$(openssl rand -hex 16)

# 2 et 3, enchaînés par && : rien ne part si l'ancien est vide, et .env ne change
# pas si ALTER ROLE échoue. Dans le conteneur, une connexion locale n'a pas besoin
# de mot de passe.
: "${OLD_DB_PASSWORD:?DB_PASSWORD absent ou vide dans .env : voir ci-dessous}" &&
printf "ALTER ROLE miamzy PASSWORD '%s';\n" "$NEW_DB_PASSWORD" \
  | docker compose exec -T db psql -U miamzy -d miamzy -v ON_ERROR_STOP=1 &&
sed -i.bak -e "s/^DB_PASSWORD=.*/DB_PASSWORD=$NEW_DB_PASSWORD/" \
  -e "s/:$OLD_DB_PASSWORD@/:$NEW_DB_PASSWORD@/" .env && rm .env.bak
# attendu : ALTER ROLE

# 4. Contrôler, sans rien afficher de secret ni le passer en argument
grep -c -F -f <(printf ':%s@\n' "$NEW_DB_PASSWORD") .env   # attendu : 2
bun -e 'const s = new Bun.SQL("postgres://miamzy:miamzy_dev@localhost:5434/miamzy"); await s`select 1`.then(() => console.log("ancien mot de passe ACCEPTÉ : rotation pas faite"), () => console.log("ancien mot de passe refusé")); await s.close();'
bun run db:status && bun run test
unset NEW_DB_PASSWORD OLD_DB_PASSWORD
```

- La base de test (`miamzy_test` ou une base `*_test` propre à un worktree) est sur le même serveur, avec le même rôle : elle change en même temps. **Tout `.env` qui pointe vers ce serveur** (autres worktrees compris) doit recevoir le nouveau mot de passe : dans le dossier de chacun, relancer seulement le `sed` de l'étape 3 (les deux variables sont encore définies dans le shell), puis le contrôle de l'étape 4.
- **Si `.env` n'a pas de ligne `DB_PASSWORD`** (fichier créé avant ce modèle), le serveur a été créé avec l'ancien défaut `miamzy_dev` (D35) : ajouter la ligne avant de recommencer à l'étape 1, `printf 'DB_PASSWORD=miamzy_dev\n' >> .env`. Si elle existe mais que le serveur refuse cette valeur, c'est que le mot de passe a déjà été changé : reprendre la valeur d'un `.env` qui fonctionne (son `DATABASE_URL`), pas une valeur devinée.
- Puis relancer l'API si elle tourne (elle a lu l'ancienne URL au démarrage).
- **`JWT_SECRET`, facultatif mais gratuit :** la clé n'est pas dans l'historique (preuve ci-dessous), mais un jeton expiré qu'elle a signé est dans la capture de l'étape 2 (D35). La changer ne coûte qu'une reconnexion :
  `sed -i.bak "s/^JWT_SECRET=.*/JWT_SECRET=$(openssl rand -hex 32)/" .env && rm .env.bak`, puis relancer l'API.
- `DEMO_PASSWORD` : 0 occurrence dans l'historique, pas de rotation nécessaire. Pour le changer quand même : nouvelle valeur dans `.env`, puis `bun run db:seed` (qui vide les tables).

**Vérifié :**
- Le script, dans une copie du dépôt hors du worktree (`.env.example`, `package.json`, le script) : `.env` créé en `-rw-------`, `DB_PASSWORD` et `DEMO_PASSWORD` de 32 caractères hexadécimaux, `JWT_SECRET` de 64, les deux URL contiennent `DB_PASSWORD` (2 lignes), toutes les autres lignes identiques au modèle ; `docker compose config` lit dans ce `.env` un `POSTGRES_PASSWORD` identique à `DB_PASSWORD`. Deuxième lancement : « Refus : .env existe déjà… », code 1, empreinte du fichier inchangée. Dans le worktree, dont le `.env` existe : même refus, `.env` inchangé.
- `test/secrets.test.ts`, 6 tests de plus : `.env.example` n'a aucune valeur pour les secrets ni de mot de passe dans les URL ; longueurs et alphabet des secrets ; la clé générée passe le contrôle de démarrage ; mot de passe placé dans les deux URL ; le reste recopié ligne à ligne ; deux tirages différents ; modèle incomplet refusé en nommant la clé ; création en `600` puis refus d'écraser (`EEXIST`), contenu inchangé.
- **Sabotage** (copie de sauvegarde) : remplacer l'option `wx` par `w` (écraser). Résultat : exactement 1 test rouge sur 10, « crée .env… et refuse ensuite de l'écraser ».
- **La rotation**, sur un PostgreSQL 18 jetable (conteneur à part, port 55434, détruit ensuite ; `docker exec -i` à la place de `docker compose exec -T db` ; la base partagée n'a pas été modifiée) et une copie de `.env` de même forme : avant, l'ancien mot de passe est accepté depuis l'hôte ; après l'étape 2, l'ancien est refusé et le nouveau accepté ; après l'étape 3, 2 URL et la ligne `DB_PASSWORD` portent le nouveau, 0 `miamzy_dev` restant ; 0 occurrence du nouveau mot de passe dans le journal du conteneur. Sur la base partagée, seul le passage par l'entrée standard de `docker compose exec -T db psql` a été essayé, avec un `select` en lecture. Le contrôle de l'ancien mot de passe (étape 4) a été lancé sur la base actuelle, avant rotation : « ancien mot de passe ACCEPTÉ : rotation pas faite » ; avec un faux mot de passe : « refusé ».
- **Erreur commise pendant cette vérification :** le premier contrôle se connectait depuis l'intérieur du conteneur (`psql -h 127.0.0.1`) et l'ancien mot de passe semblait encore accepté. L'image `postgres` fait confiance aux connexions locales du conteneur sans mot de passe : seule une connexion depuis l'hôte vérifie le mot de passe. Le contrôle passe donc par l'hôte.

**Limites assumées :**
- **La rotation est faite sur un seul poste**, celui de la capture (14/12) : chaque autre membre du groupe doit la lancer sur sa base, personne ne peut l'imposer. Jusque-là, `miamzy_dev` ouvre encore sa base locale (non exposée hors du poste, sauf le port publié sur `0.0.0.0`, voir D35).
- À l'étape 3, `sed` reçoit l'ancien et le nouveau mot de passe en argument : ils sont visibles un instant dans la liste des processus, pour un autre utilisateur de la même machine. Acceptable sur un poste personnel. Les autres commandes ne les reçoivent pas en argument (`printf` est interne au shell ; le contrôle de l'étape 4 lit le motif par `grep -f`).
- Si l'instruction `ALTER ROLE` échouait, PostgreSQL écrirait l'instruction, mot de passe compris, dans le journal du conteneur. Avec une valeur hexadécimale, l'instruction est toujours bien formée.
- Dans le conteneur, la connexion locale se passe de mot de passe : qui accède à Docker sur le poste est administrateur de la base, quel que soit `DB_PASSWORD`.
- En production, les secrets viendraient de la plateforme d'hébergement (variables d'environnement, gestionnaire de secrets), pas d'un fichier `.env`. Non traité : il n'y a pas de production.
- Chaque poste a son propre `DEMO_PASSWORD` : une démonstration sur un autre poste se fait avec le `.env` de ce poste.

**Preuve de l'étape 9** (`preuves/bloc2/etape-9/`, rejouable sans API ni base : `bash preuves/bloc2/etape-9/capturer.sh > preuves/bloc2/etape-9/captures.txt`). Le script fouille les 484 versions de fichiers et tous les messages des 191 commits de toutes les branches et étiquettes au moment de la capture (`git rev-list --all`), plus chaque ligne ajoutée (`git log --all -p`, fusions comprises). Les valeurs de `.env` passent à `grep` par un fichier temporaire supprimé à la fin, jamais en argument, et ne sont jamais affichées.
- `.env` : ignoré (`.gitignore:2`), 0 fichier suivi, 0 commit ; `.env.example` n'a aucune valeur pour les secrets ni de mot de passe dans les URL.
- `JWT_SECRET` : 64 caractères hexadécimaux.
- Secrets actuels de `.env` : `JWT_SECRET` **0** version de fichier, 0 message, 0 fichier suivi ; `DEMO_PASSWORD` **0**, 0, 0 ; `DB_PASSWORD` **0**, 0, 0 : capture rejouée **après la rotation** (14/12, sur le poste de la capture : `ALTER ROLE` puis les 5 `.env` du dépôt et des worktrees mis à jour ; l'ancien mot de passe est refusé par PostgreSQL, `28P01 password authentication failed`, et les tests passent avec le nouveau). Avant la rotation, la même recherche le trouvait dans 13 versions.
- Témoins : `ci_only_not_a_secret` est trouvé (16 versions) ; l'ancien défaut `${DB_PASSWORD:-miamzy_dev}` est trouvé dans 8 anciennes versions et 0 fois dans `docker-compose.yml` aujourd'hui : la recherche lit bien l'historique, pas seulement l'état actuel.
- Motifs génériques (clé de secret suivie d'une valeur, défaut `${VAR:-…}`, littéral `secret`/`password`, clé privée, URL avec mot de passe, jetons GitHub, AWS, OpenAI, Slack, JWT, repli écrit en dur après une variable de secret) : 32 lignes distinctes, **toutes expliquées** (ancien `miamzy_dev`, base de la CI, clé des tests, jetons expirés des captures, comptes jetables des tests et des preuves, et la valeur inventée du témoin, citée dans la note de revue ci-dessous : une nouvelle explication, ajoutée à la rotation), 0 non expliquée, 0 masquée ; témoin : chacun des 9 motifs, seul, détecte sa ligne fabriquée ; témoin inverse : une lecture `process.env` sans repli est écartée.
- `miamzy_dev` : trouvé, comme attendu, dans 16 versions écrites par des commits de `README.md`, `.env.example` et `docker-compose.yml` ; aujourd'hui seulement dans ce journal et dans le script de preuve, qui l'expliquent ou le cherchent ; 0 dans `docker-compose.yml`.

**Limites de la preuve :**
- Elle cherche des valeurs exactes et des motifs : un secret encodé (base64) ou coupé en deux lignes lui échapperait.
- Elle ne voit que l'historique de ce clone : les références que GitHub garde sans qu'on les récupère (`refs/pull/*`), les forks et les objets jamais poussés n'y sont pas. Le nombre de commits varie avec les branches en cours.
- Les sorties de l'étape 9 elles-mêmes sont exclues des motifs génériques (elles recopient les lignes trouvées) ; la recherche des valeurs exactes, elle, couvre leurs versions commitées. Le `captures.txt` en cours d'écriture est exclu des « fichiers suivis aujourd'hui » : le script lisait sa propre sortie à moitié écrite (relevé en rejouant la preuve après la revue).

**Revue de code de la PR #24 (corrections avant fusion) :**
- **Chemins encodés dans les tests** : `new URL(…).pathname` encode les espaces (`Mes Projets` → `Mes%20Projets`), et les tests auraient échoué dans un dossier qui en contient. Remplacé par `join(import.meta.dir, …)`. Le motif n'apparaissait nulle part ailleurs dans le code de cette étape.
- **Un repli écrit en dur échappait à la preuve** : toute ligne contenant `process.env` était écartée, donc `process.env.JWT_SECRET ?? "secret-en-dur"` aussi. Ne sont plus écartées que les lectures **sans** repli littéral (`?? "…"`, `|| "…"`, `:-…`), et un motif détecte le repli après une variable de secret. Témoin ajouté : cette ligne est détectée ; témoin inverse : `DB_PASSWORD: process.env.DB_PASSWORD` est bien écartée. Sabotage (remettre l'ancien filtre) : exactement ce témoin passe à « NON DÉTECTÉE ».
- **`setup:env` dans un nouveau worktree ou clone** tirait un `DB_PASSWORD` que le serveur déjà créé ne connaît pas. Nouvelle option `--db-password-from <fichier>` : reprend `DB_PASSWORD` d'un `.env` existant, sans l'afficher, et le place dans les deux URL ; les autres secrets restent tirés au hasard ; un fichier absent ou sans `DB_PASSWORD` arrête le script sans rien écrire. Documentée dans le README et plus haut (« Vous avez déjà une base »). Testée : 3 tests (reprise et URL, lecture avec guillemets et refus, rien d'écrit si la source n'a pas de `DB_PASSWORD`) ; essayée en ligne de commande dans une copie du dépôt (chemin relatif, fichier absent → code 1, option inconnue → code 2). Sabotage : ignorer la valeur reprise → exactement le test de reprise échoue.
- **Le témoin des motifs comptait des lignes**, pas chaque motif : une ligne reconnue par un autre motif masquait un motif muet. Chaque motif est maintenant essayé seul contre sa propre ligne, un résultat par motif.
- **Valeurs entre guillemets dans `.env`** (`JWT_SECRET="…"`) : les guillemets et un `\r` final sont retirés avant la recherche et la mesure de longueur, comme Bun les lit.
- **Le mot de passe passait en argument au contrôle de rotation** (`grep -c ":$NEW_DB_PASSWORD@"`) : remplacé par `grep -c -F -f <(printf ':%s@\n' …)`. Limite mise à jour : seul le `sed` le reçoit encore en argument.
- **En-têtes de fichier mal reconnus** : toute ligne `+++ ` changeait de fichier, y compris une ligne ajoutée qui commence par `++`. Un en-tête n'est plus reconnu que dans l'en-tête d'un diff (entre `diff --git` et le premier `@@`), juste après une ligne `--- `. Vérifié sur un diff fabriqué : la ligne `++ b/fausse-entete` reste attribuée à son fichier.
- **Dossier temporaire des tests** : supprimé dans un `finally` (`force: true`), même si le test échoue ; il contient un `.env` avec des secrets.
- **Fins de ligne Windows** : `.env.example` en CRLF laissait un `\r` dans les valeurs. Ramenées à LF avant découpage ; testé. Sabotage : sans la conversion, le test CRLF échoue, et celui de la reprise aussi (sa source est écrite en CRLF), rien d'autre.
- **La rotation s'arrête si l'ancien mot de passe est vide** (`: "${OLD_DB_PASSWORD:?…}"`), et `ALTER ROLE` et `sed` sont enchaînés par `&&` : rien ne part, `.env` ne change pas. La procédure dit quoi faire si la ligne `DB_PASSWORD` manque. Rejouée sous zsh sur un PostgreSQL jetable : `.env` sans `DB_PASSWORD` → arrêt, base inchangée (l'ancien mot de passe toujours accepté) ; `.env` complet → ancien refusé, nouveau accepté, contrôle de l'étape 4 → 2, 0 occurrence dans le journal du conteneur.
- Preuve rejouée et images régénérées ; les chiffres de la preuve ci-dessus sont ceux de la nouvelle capture.

## D37 – Ce que dit le jeton partenaire (bloc 2, étape 10)
**Question de l'énoncé : comment votre jeton dit-il ce qu'il autorise ?**

**Choix (groupe) :** un JWT signé **comme les autres** (même clé `JWT_SECRET`, même algorithme `HS256`, même vérification, D17 et D20), dont le contenu dit lui-même ce qu'il ouvre :

| Champ | Valeur | Sens |
|---|---|---|
| `sub` | id de la ligne `partners` (UUIDv7) | Qui appelle : un partenaire, pas un compte (même champ que D18). |
| `role` | `partner` | Le rôle que les `x-roles` du contrat comparent (D25). |
| `scope` | `orders:read` | **Ce qu'il autorise** : lire des commandes, rien d'autre (D38). |
| `restaurantId` | id du restaurant | **Sur quoi** : un seul restaurant. |
| `iat`, `exp` | dates | 30 jours de validité (voir plus bas). |

Aucun nom de partenaire ni donnée personnelle dans le jeton : il est lisible sans la clé (D18).

- **`partner` est un rôle du code, pas de la base.** Il est ajouté à `ROLES` (`src/auth.ts`), pas à l'enum `user_role` : un partenaire n'est pas un utilisateur (pas de compte, pas de mot de passe, pas de connexion par `POST /v1/tokens`). Le compilateur a obligé à le traiter dans le `switch` exhaustif de `ownOrders` (D23) : un partenaire n'y voit **rien** (`false`), au cas où une route existante l'accepterait un jour par erreur.
- **La vérification contrôle la forme** (`verifyAccessToken`) : une portée inconnue, un jeton `partner` sans `restaurantId` valide, ou un jeton de compte qui porterait un `restaurantId` → 401 `UNAUTHENTICATED`, comme un rôle inconnu.
- **Émission : un script d'administration local**, `bun run partner:issue "<nom>" <restaurantId>` (`apps/api/scripts/partner-issue.ts`). Il crée la ligne `partners`, puis écrit le jeton **une seule fois**, seul sur la sortie standard (les messages vont sur la sortie d'erreur) ; le jeton n'est stocké nulle part. Comme pour les comptes admin (D16), il faut déjà avoir la main sur la machine, le `.env` et la base. Le tableau de D14 prévoyait « émettre ou révoquer : admin » ; c'est bien un administrateur qui le fait, mais par un script, pas par une route.
- Le script racine appelle `bun` directement au lieu de `bun run --filter` (règle du monorepo) : essayé, `--filter` préfixe chaque ligne de sortie par le nom du paquet (le jeton capturé par `$(…)` serait faux) et coupe un argument entre guillemets en plusieurs (`"Stats Resto"` devenait deux arguments). **Révisé en revue de la PR #25** (voir D39) : les scripts sont déclarés dans `apps/api/package.json`, et la racine délègue par `cd apps/api && bun run partner:…`, sans `--filter`.

**Durée de vie : 30 jours** (`PARTNER_TTL_SECONDS`), distincte de `JWT_TTL_SECONDS`, qui reste plafonné à 900 secondes pour les comptes (D19). Une application serveur ne se « reconnecte » pas toutes les 15 minutes : il faudrait lui confier un secret de plus pour renouveler son jeton. Ce qui rend la durée acceptable, c'est que **le retrait ne dépend pas de l'expiration** : chaque requête d'un partenaire relit sa ligne, et un `revoked_at` posé coupe l'accès à la requête suivante (D39). L'expiration ne sert plus qu'à borner un jeton oublié.

**Parce que :**
- L'API sait déjà vérifier un JWT HS256 en une ligne (D20) : aucune dépendance, aucun second mécanisme d'authentification à expliquer ni à protéger.
- La portée et le restaurant sont **signés** : le partenaire ne peut pas élargir son droit en réécrivant le contenu (testé en D38).

**Écarté :**
- **Clé opaque en base** (chaîne aléatoire stockée hachée, retrouvée à chaque requête) : révocable par construction, mais c'est un second mécanisme d'authentification à côté du JWT (format, hachage, recherche, en-tête), et la ligne `partners` relue en D39 donne déjà la révocation.
- **Route admin d'émission** (`POST /v1/partners`) : une surface d'attaque de plus, qui fabrique des accès ; l'énoncé ne demande que l'idée du jeton limité. Même raisonnement que D16.
- Ajouter `partner` à l'enum `user_role` : il faudrait un compte et un mot de passe à un programme qui n'en a pas besoin, et `POST /v1/tokens` saurait alors émettre un jeton partenaire.

**Vérifié** (`test/partners.test.ts`, section « ce que dit le jeton partenaire », 5 tests) : l'émission crée la ligne (nom, restaurant, `revoked_at` nul) ; en-tête `HS256`, clés exactement `exp, iat, restaurantId, role, scope, sub`, `exp - iat` = 2 592 000 s, le nom du partenaire absent du contenu ; restaurant inconnu → aucun jeton, 0 ligne ; créer et payer une commande avec ce jeton → 403 `FORBIDDEN`, 0 commande, 0 paiement, commande toujours `pending` ; `GET /v1/orders`, `GET /v1/orders/{id}`, `GET /v1/users/{id}`, `GET /v1/admin/orders` et `PATCH /v1/orders/{id}` → 403 sans l'id de la commande dans la réponse, statut inchangé ; témoin : un client garde l'accès à ses routes. Le script refuse sans arguments, avec un `restaurantId` qui n'est pas un UUID (code 2) et avec un restaurant inconnu (code 1, rien d'écrit).

**Limites assumées :**
- Le jeton n'est affiché qu'une fois et n'est stocké nulle part : s'il est perdu, on en émet un autre (nouvelle ligne) et on révoque l'ancien.
- Un partenaire = un restaurant. Une application qui sert dix restaurants reçoit dix jetons.
- 30 jours restent longs si la relecture de la ligne (D39) venait à être retirée : c'est la seule chose qui rend cette durée acceptable, et elle est testée.

## D38 – Où le droit du partenaire est vérifié (bloc 2, étape 10)
**Question de l'énoncé : où vérifiez-vous ce droit ?**

**Choix (groupe) :** **dans le contrat, appliqué à un seul endroit du code**, exactement comme les rôles (D25).
- L'opération partenaire déclare sa portée dans le contrat (2.5.0) : `GET /v1/restaurants/{id}/orders` (`listRestaurantOrders`) a `x-roles: [partner]` **et** `x-scopes: ["orders:read"]`.
- `operation()` (`src/http.ts`), passage obligé de toute route privée, contrôle le rôle **puis** la portée, avant les paramètres, le corps et la base. La règle des portées va dans les deux sens (`scopeAllows`) :
  1. une opération qui déclare `x-scopes` exige un jeton qui porte l'une d'elles ;
  2. un jeton qui porte une portée n'atteint, parmi les opérations **privées**, **que** celles qui la déclarent (les opérations publiques, `createUser` et `createToken`, ne lisent aucun jeton : la règle ne s'y applique pas, corrigé en revue).
  Sinon : **403 `FORBIDDEN`** (« Action réservée aux jetons de portée : orders:read. » ou « Ce jeton a une portée limitée qui ne couvre pas cette action. »). Un jeton de compte n'a pas de portée : rien ne change pour lui.
- **`x-scopes` est validé au chargement du contrat** (`checkScopes`, comme `checkRoles`) : une liste non vide de portées connues. Une faute de frappe (`order:read`), une valeur seule ou une liste vide empêchent l'API de démarrer.
- **Le restaurant vient du jeton** (D22) : la requête SQL filtre `restaurant_id = <restaurantId du jeton>`. L'`{id}` de l'URL doit être ce restaurant ; un autre donne **404 `RESTAURANT_NOT_FOUND`**, le même corps qu'un restaurant qui n'existe pas (D24 : on ne confirme pas son existence). La pagination est celle de `GET /v1/orders` (`orderPage`, même curseur, 100 au plus).
- **Minimisation des données (RGPD)** : la réponse utilise un nouveau schéma `PartnerOrder` (`id`, `status`, `items`, `totalCents`, `discountCents`, `currency`, `createdAt`), sans `userId` ni `courierId`. Une application de statistiques n'a pas besoin de savoir qui commande ni qui livre. Liste blanche dans `toPartnerOrder` et `additionalProperties: false` dans le contrat. `discountCents` y est toujours présent (0 sans code) : nouveau schéma, aucune ancienne application à ménager (D11).

**Deux barrières indépendantes contre « créer ou payer » :** `createOrder` et `payOrder` n'ont pas `partner` dans `x-roles` (barrière 1, le rôle), et ne déclarent pas `orders:read` (barrière 2, la portée). Chacune suffit seule : les sabotages ci-dessous retirent l'une, puis l'autre.

**Contrat 2.5.0, additif :** une route, deux schémas, une extension, une erreur 401 (D39). Le 403 est ajouté aux réponses de `GET /v1/orders`, `GET /v1/orders/{id}` et `GET /v1/users/{id}`, qui ne le déclaraient pas parce que tous les rôles y avaient accès : sans cela, le 403 reçu par un partenaire devenait une 500 `CONTRACT_VIOLATION` du garde-fou. Une nouvelle erreur déclarée n'atteint que du code qui utilise un jeton partenaire.

**Parce que :**
- Même raison qu'en D25 : un contrôle écrit dans chaque handler s'oublie à la première route copiée ; dans `operation()`, le handler ne s'exécute pas sans lui.
- La règle « un jeton limité n'atteint, parmi les routes privées, que ce qui déclare sa portée » ferme par défaut : une route privée ajoutée demain sans `x-scopes` reste fermée au partenaire, même si quelqu'un ajoute `partner` à ses rôles.
- 403 et non 404 sur les routes refusées : elles sont dans le contrat public (D24, D25). 404 sur le restaurant d'un autre : c'est une ressource, son existence ne se confirme pas.

**Écarté :**
- **Commandes complètes avec `userId`** (réutiliser le schéma `Order`) : moins de contrat à écrire, mais l'identifiant du client permet de suivre les habitudes d'une personne d'un restaurant à l'autre, sans utilité pour des statistiques.
- Un middleware par préfixe (`/v1/restaurants/*` réservé aux partenaires) : rejeté en D25 pour la même raison, la règle dépendrait du nom du chemin.
- Lire le restaurant dans l'URL et le comparer au jeton en 403 : le 403 révélerait que le restaurant existe.

**Vérifié** (`test/partners.test.ts`, sections « lire les commandes de son restaurant » et « la portée est vérifiée dans operation() », 9 tests ; 14 dans le fichier à ce stade) : son restaurant → 200, ses 3 commandes et aucune de l'autre restaurant ; clés exactes de chaque commande, et aucun identifiant de client ni de livreur dans la réponse, avec témoin positif (le même détecteur trouve les 3 ids de commande dans cette réponse, et l'id du client dans sa propre liste) ; autre restaurant → 404 au corps identique à celui d'un restaurant inexistant ; pagination (2 + 1, curseur, `limit=101` → 400) ; client, livreur, admin sur la route partenaire → 403 « réservée au rôle : partner » ; jeton `partner` sans portée → 403 ; jeton `client` portant `orders:read` → 403 sur `POST /v1/orders` (0 commande) et `GET /v1/orders`, témoin : le même contenu sans portée → 201 et 200 ; restaurant ou portée réécrits sans re-signer → 401, témoin : le jeton d'origine → 200 ; `x-scopes` mal écrit (`order:read`, valeur seule, liste vide) → refus au démarrage.

**Sabotages** (sur une copie de sauvegarde, restaurée et comparée octet pour octet ensuite) :
- **Contrôle de la portée retiré** (`scopeAllows` dans `operation()`) : 2 rouges sur 131, exactement « un jeton partenaire sans portée… » et « un jeton qui porte une portée n'atteint que… ». Les tests « créer ou payer : 403 » et « aucune autre route existante : 403 » restent verts : la barrière du rôle tient seule.
- **Contrôle du rôle retiré** : 7 rouges, les 6 tests de rôles de l'étape 5 et « un compte sur la route partenaire : 403 » (le client y reçoit encore 403, mais par la portée, avec un autre message). Les tests « créer ou payer » et « aucune autre route » **restent verts** : la barrière de la portée tient seule.
- **Restaurant lu dans l'URL au lieu du jeton** (comparaison retirée, `restaurant_id = {id}`) : 1 rouge, exactement « les commandes d'un autre restaurant : 404 ».
- **Commande complète renvoyée au partenaire** (`...order` dans `toPartnerOrder`) : 3 rouges avec le garde-fou du contrat (il transforme la fuite en 500, D12) ; avec `VALIDATE_RESPONSES=false`, 1 rouge, exactement le détecteur « ni client ni livreur dans la réponse ».

**Trouvé à l'intégration avec les étapes 7 et 8 (corrigé avant la PR) :** la route de recherche `GET /v1/restaurants` (étape 8) ne déclarait pas de 403 dans le contrat. Un jeton partenaire, refusé par `x-roles`, recevait donc une **500** `CONTRACT_VIOLATION` au lieu de 403 : le garde-fou des réponses refuse un statut que le contrat ne prévoit pas. Le test « aucune autre route existante : 403 partout » appelle maintenant aussi la recherche et `PATCH /v1/users/{id}` (étape 7) ; il était rouge (403 attendu, 500 reçu) avant l'ajout du 403 au contrat. **Limite :** rien n'oblige encore une opération dont `x-roles` exclut un rôle à déclarer 403 ; le prochain oubli serait attrapé par un test, pas au démarrage.

**Limites assumées :**
- `orderPage` est réutilisée telle quelle : sa requête lit `user_id` en mémoire, seule la liste blanche de `toPartnerOrder` l'empêche de sortir (avec le contrat et le test). La barrière « la donnée n'est même pas lue » de D9 n'est pas tenue ici ; une requête propre au partenaire la rétablirait, au prix d'une seconde requête de pagination à maintenir.
- Pas d'index `(restaurant_id, id DESC)` : la liste d'un restaurant s'appuie sur l'index `restaurant_id` ou sur la clé primaire. Suffisant à 250 commandes par restaurant, non mesuré (pas d'`EXPLAIN` dans cette étape).
- `x-scopes` est une extension maison, comme `x-roles` : les outils OpenAPI standards l'affichent sans la comprendre.
- Un `?userId=` ou autre paramètre inconnu est ignoré en silence (D22), ici aussi.

## D39 – Retirer l'accès à un partenaire (bloc 2, étape 10)
**Question de l'énoncé : comment retirez-vous l'accès à ce partenaire sans toucher aux autres ?**

**Choix (groupe) :** une table **`partners`** (`id` UUIDv7, `name`, `restaurant_id` → `restaurants`, `created_at`, `revoked_at` nullable), et **une lecture de sa ligne à chaque requête d'un jeton partenaire**.
- Le middleware `authenticate` (`src/auth.ts`), après la vérification de la signature, relit la ligne du partenaire (`sub` du jeton) : `SELECT 1 FROM partners WHERE id = $1 AND revoked_at IS NULL`. Partenaire inconnu ou révoqué → **401 `TOKEN_REVOKED`** (« L'accès de ce partenaire a été retiré : ce jeton n'est plus valable. »), sur toute route, avant le contrôle du rôle.
- Retrait : `bun run partner:revoke <partnerId>` (`apps/api/scripts/partner-revoke.ts`) pose `revoked_at = now()` sur **cette** ligne. Effet à la requête suivante. La clé de signature ne change pas : les jetons des comptes et des autres partenaires restent valables, rien n'est à redistribuer.
- La ligne n'est jamais supprimée : on garde à qui l'accès avait été donné, et quand il a été retiré. Révoquer deux fois ne change rien (la date de la première révocation est gardée).
- `TOKEN_REVOKED` est dit au partenaire, comme `TOKEN_EXPIRED` (D19) : il lui dit quoi faire (demander un nouvel accès) et ne l'aide pas à fabriquer un jeton, puisqu'il faut déjà un jeton bien signé pour recevoir ce message.

**Migration :** `20261214120000_partners`, additive (une table neuve, rien n'est modifié). SQL produit par `prisma migrate diff` (lecture seule) puis complété à la main par deux `CHECK` que Prisma ne modélise pas : nom de 1 à 100 caractères visibles, révocation postérieure à la création. Clé étrangère `ON DELETE RESTRICT` écrite explicitement. Appliquée à la base de développement par `bun run db:migrate` (`migrate deploy`) ; `bun run --filter @miamzy/api db:drift` : « No difference detected ». La table est ajoutée au `TRUNCATE` du seed et des tests : sans cela, PostgreSQL refuse de vider `restaurants`, référencée par `partners`.

**Parce que :**
- C'est la seule façon de retirer **un** accès avant l'expiration sans toucher aux autres : un JWT seul ne peut pas être « repris », et changer la clé révoquerait tout le monde.
- Le coût est borné : une lecture par clé primaire, **seulement** pour les jetons partenaires. Les comptes gardent le choix de D18 (aucune lecture en base pour décider des droits).
- C'est ce qui rend acceptables les 30 jours de D37 : la durée de vie ne borne plus la fenêtre d'un jeton volé, la révocation le fait.

**Écarté :**
- **Durée courte sans liste** (jeton de 15 minutes, comme les comptes) : il faudrait un moyen de le renouveler, donc un secret de plus confié au partenaire, et le retrait attendrait quand même l'expiration du dernier jeton.
- **Clé opaque en base** : voir D37 ; la ligne `partners` donne la révocation sans second mécanisme d'authentification.
- Changer `JWT_SECRET` pour retirer un partenaire : déconnecte tous les comptes et tous les autres partenaires.
- Une liste de jetons révoqués (par `jti`) : il faudrait la garder jusqu'à l'expiration de chaque jeton, et elle ne dit pas qui est autorisé, seulement qui ne l'est plus. La ligne `partners` dit les deux.

**Vérifié** (`test/partners.test.ts`, section « retirer l'accès à un partenaire », 5 tests ; 19 tests dans le fichier) : deux partenaires du même restaurant, le premier révoqué → 401 `TOKEN_REVOKED` dès l'appel suivant, sans donnée ; le second → 200, un client → 200, en base un seul `revoked_at` posé ; un partenaire révoqué qui tente de créer une commande → 401 (pas 403), 0 commande ; un jeton bien signé pour un partenaire sans ligne → 401 `TOKEN_REVOKED` ; révoquer deux fois garde la première date, révoquer un inconnu ne fait rien ; espion des requêtes SQL : une requête de client n'envoie aucune requête sur `partners`, témoin : deux requêtes partenaires en envoient exactement deux. Le script refuse sans argument ou avec autre chose qu'un UUID (code 2), et un id inconnu (code 1).

**Sabotage** (sur une copie de sauvegarde, restaurée et comparée ensuite) : retirer la relecture de la ligne dans `authenticate`. Résultat : 4 rouges sur 136, exactement les 3 tests de refus en 401 et l'espion (qui n'observe plus les 2 lectures attendues). Les autres tests du fichier restent verts : signature, rôle et portée ne dépendent pas de cette lecture.

**Limites assumées :**
- Une lecture SQL par requête de partenaire. Un cache de quelques secondes réduirait le coût, au prix d'un délai de révocation.
- **Panne de la base → 500 pour les partenaires** (décision de la revue de la PR #25) : si la relecture de `partners` échoue, l'erreur remonte au gestionnaire global, 500 `INTERNAL_ERROR` avec un message générique, comme pour toute route qui lit la base. Un 503 serait plus juste, mais demanderait de le déclarer dans le contrat sur toutes les opérations privées.
- Une requête déjà en cours au moment de la révocation se termine normalement : le retrait vaut pour la requête **suivante**.
- La révocation se fait par un script sur la machine : aucune trace de **qui** a révoqué (seulement quand).
- `partner:issue` et `partner:revoke` écrivent dans la base désignée par `DATABASE_URL` sans garde-fou d'hôte (contrairement au seed, ils ne vident rien) : un administrateur qui pointe le `.env` vers la production émet un vrai accès, ce qui est voulu.

**Revue de code de la PR #25 (corrections avant fusion) :**
- **Une opération rattachée au mauvais chemin** : à la fusion de `main` (étapes 7 et 8), le bloc `/v1/restaurants/{id}/orders` s'est retrouvé entre le `get` et le `patch` de `/v1/users/{id}`, donc `updateUser` était déclaré sur `PATCH /v1/restaurants/{id}/orders`. Rien ne cassait : la validation passe par l'`operationId`, pas par le chemin. Le bloc est déplacé, `api.d.ts` régénéré (`paths["/v1/users/{id}"]` a de nouveau `patch`, la route partenaire n'a que `get`). Nouveau test : chaque route montée dans Hono existe au même chemin et à la même méthode dans le contrat, et inversement. Rejoué contre le contrat fautif : exactement ce test échoue.
- **Comparaison sensible à la casse** entre `{id}` et le `restaurantId` du jeton : un UUID tapé en majuscules (accepté par le contrat) donnait 404 sur son propre restaurant. `issuePartner` signe maintenant l'id **renvoyé par l'`INSERT`** (forme canonique de la base) et la route compare en minuscules. Testé dans les deux sens (jeton émis avec l'id en majuscules → 200 en minuscules et en majuscules ; jeton qui porte l'id en majuscules → 200 en minuscules). Sabotages : comparaison stricte remise → exactement ces 2 tests échouent ; id tapé signé au lieu de celui de la base → exactement le premier.
- **`btrim` ne retire que l'espace** : un nom fait de tabulations ou de sauts de ligne passait `partners_name_not_blank`. La migration `partners` étant déjà appliquée à la base de développement, elle n'est pas modifiée : nouvelle migration `20261214160000_partners_name_check`, qui remplace la contrainte par `name ~ '\S' AND char_length(name) <= 100`. Elle est appliquée à la base de développement par `bun run db:migrate`, et `db:drift` répond « No difference detected ». Le script compte la longueur en caractères (`[...name.trim()].length`, comme `char_length`), plus en unités UTF-16. Testé : trois espaces, tabulation et saut de ligne, 101 caractères → refusés ; témoin : un nom normal et 100 « é » → acceptés.
- **Scripts racine hors du workspace** (règle du monorepo) : `partner:issue` et `partner:revoke` sont déclarés dans `apps/api/package.json` ; la racine délègue par `cd apps/api && bun run partner:…`. Essayé avant de l'adopter : `"Stats Resto"` reste un seul argument et la sortie standard ne contient que le jeton (`--filter` restait écarté, voir D37). Le script de preuve n'affiche que la commande tapée.
- **Formulation de la règle des portées** : « un jeton à portée n'atteint que les opérations qui la déclarent » ne vaut que pour les opérations **privées** ; les publiques (`createUser`, `createToken`) ne lisent aucun jeton. Corrigé dans le contrat, dans `http.ts` et en D38, sans changement de code.
- **Panne de la base pendant la relecture de `partners` → 500** : gardé, écrit dans les limites ci-dessus.
- 4 tests ajoutés : 23 dans `test/partners.test.ts`. La preuve est rejouée avec les nouveaux scripts, avec les mêmes résultats ; 2 lignes `partners` de plus, révoquées ensuite.

**Preuve de l'étape 10** (`preuves/bloc2/etape-10/`, `API=http://localhost:3102 bash preuves/bloc2/etape-10/capturer.sh`, API lancée avec `RATE_LIMIT_CAPACITY=100000` après `bun run db:migrate` ; images `capture-1.png` à `capture-3.png` par `bash preuves/bloc2/images.sh`). Le script émet le jeton avec `bun run partner:issue` pour le premier restaurant de démo ; le jeton n'apparaît jamais (`<jeton>`), seul son contenu décodé est montré (`sub`, `role: partner`, `scope: orders:read`, `restaurantId`, 30 jours). Les trois appels demandés :
- **lire les commandes de ce restaurant → 200** : parcours complet en 3 pages, 250 commandes, autant qu'en base pour ce restaurant (5 002 au total), 0 commande d'un autre restaurant (vérifié en base). Clés des commandes : `createdAt, currency, discountCents, id, items, status, totalCents`. Détecteur : les 10 identifiants de clients et de livreurs de ces commandes, lus en base, sont trouvés **0** fois dans les réponses ; témoin positif : les 250 identifiants de commandes y sont trouvés 250 fois ;
- **créer, puis payer une commande → 403** `FORBIDDEN` (« réservée au rôle : client »), commandes et paiements en base inchangés, commande toujours `pending` ;
- **lire les commandes d'un autre restaurant → 404** `RESTAURANT_NOT_FOUND`, même corps que pour un restaurant inexistant.

En bonus : `bun run partner:revoke`, puis le même appel → 401 `TOKEN_REVOKED` ; un second partenaire du même restaurant, signé avec la même clé → toujours 200.

**Limites de la preuve :**
- Elle laisse des lignes dans la table `partners` de la base de développement : 7 lignes `… (preuve)` (deux essais du script, dont un interrompu par une commande `head` absente de macOS, la première capture, puis la capture rejouée après la revue de la PR #25). Les jetons de ces exécutions n'ont été écrits que dans des fichiers temporaires effacés ; par précaution, les lignes restées actives ont été révoquées après chaque capture avec `bun run partner:revoke` : les 7 sont révoquées. Un `bun run db:seed` les vide.
- **Erreur corrigée pendant la capture :** le témoin ne trouvait que 189 identifiants de commandes sur 250. `grep -oFf` de macOS manque des correspondances sur une très longue ligne (une page JSON) ; le détecteur aurait pu être muet de la même façon. Il cherche maintenant chaque identifiant séparément (`grep -qF`), et le témoin trouve 250 sur 250.
- La preuve montre la barrière du rôle (le message cite le rôle `client`) ; celle de la portée, seule, est prouvée par les tests et les sabotages de D38, pas par une capture.

## D40 – Les tests de sécurité : une attaque par règle (bloc 2, étape 11)
**Questions de l'énoncé : quelles attaques testez-vous ? Comment créez-vous les comptes et les jetons nécessaires aux tests ?**

**Choix (groupe) :** un fichier [`apps/api/test/attacks.test.ts`](apps/api/test/attacks.test.ts), **un `describe` par règle du cours**, chaque test écrit comme l'attaquant enverrait sa requête. Chaque test vérifie un **refus** : le code HTTP et le code d'erreur exacts, **et** une base identique avant et après l'attaque. Il est lancé par la commande de tous les tests (`bun run test`), avec ceux du TP 1. Les tests détaillés de chaque étape restent dans leur fichier : celui-ci est le résumé exécutable, règle par règle.

Les 8 règles du cours ne sont pas dans l'énoncé du TP (elles sont dans les slides). Le groupe en a **déduit 9 des étapes** : une par étape de sécurisation, plus celle du jeton limité. À confronter aux slides, les intitulés peuvent changer :

| Règle | Attaque rejouée | Refus attendu |
|---|---|---|
| 1. L'identité se vérifie, le rôle ne se choisit pas | s'inscrire avec `"role": "admin"` ; deviner si un e-mail a un compte | 422 sur `role` ; même 401, octet pour octet, compte connu ou non |
| 2. Un jeton est signé, vérifié et expire | `alg: none` qui se dit admin ; vrai jeton de client réécrit en admin ; jeton expiré | 401 `UNAUTHENTICATED` ; 401 `UNAUTHENTICATED` ; 401 `TOKEN_EXPIRED` |
| 3. Chacun ses données | l'id d'un autre dans l'URL : lire, payer sa commande, lire son profil | 404 `ORDER_NOT_FOUND` (et 404 au paiement), 404 `USER_NOT_FOUND` |
| 4. Refus par défaut, rôles | un client sur la route admin, puis qui passe une commande à « livrée » | 403 `FORBIDDEN` deux fois |
| 5. Limiter les essais | 6 mots de passe en série, puis le bon | 5 × 401, puis 429 `LOGIN_LOCKED` avec `Retry-After`, même pour le bon |
| 6. Liste blanche des champs et des valeurs | `role` dans son profil, `price: 0`, quantité −5, statut `refunded` | 422 `VALIDATION_FAILED` quatre fois |
| 7. Requêtes paramétrées | `' OR '1'='1`, `x'; DROP TABLE restaurants; --`, `%%` dans la recherche | 200 avec 0 résultat ; témoin : `chez` trouve le restaurant |
| 8. Aucun secret dans le code | la vraie API (`src/index.ts`, clé aléatoire passée par l'environnement) : jeton signé avec chacune des clés connues du dépôt ; la même API sans clé, ou avec une clé courte | 401 pour chaque clé ; code de sortie 1, elle ne démarre pas |
| 9. Un jeton limité au strict nécessaire | jeton partenaire qui crée, paie, lit un autre restaurant, puis révoqué | 403, 403, 404, puis 401 `TOKEN_REVOKED` |

Soit 13 attaques sur 9 règles (6 demandées au minimum), plus un témoin.

**Comptes et jetons :** tout est créé **dans la base de test** (`*_test`, seule acceptée par `test/setup.ts`), vidée avant chaque test. Les comptes viennent des helpers existants (`makeWorld`, `makeUser`) ; les jetons sont signés avec `TEST_AUTH`, une clé propre aux tests, jamais celle de `.env` ; le jeton partenaire vient de `issuePartner`, la fonction du script d'administration. Aucun test n'utilise les comptes de démo ni `DEMO_PASSWORD` : les tests tournent sur un poste neuf et en CI sans aucun secret. La règle 8 lance le **vrai point d'entrée** `src/index.ts` dans un processus à part, sur un port libre et la base de test, avec une clé aléatoire tirée dans le test, comme en production où la clé vient de l'environnement : une clé de repli écrite dans `index.ts` serait donc rejouée.

**« Rien de modifié en base » : une empreinte de toute la base** (`dbFingerprint` dans [`apps/api/test/helpers.ts`](apps/api/test/helpers.ts)). Pour chaque table de `public` (lue dans `information_schema`, donc une table ajoutée demain est comptée ; `_prisma_migrations` exclue), le nombre de lignes et une md5 du contenu trié. Le helper `refused()` la prend avant et après l'attaque et exige l'égalité. Le nom de table passe par `sql(name)` (identifiant échappé) : le garde-fou de D34 l'accepte.

**Parce que :**
- Un refus qui écrit avant de refuser n'est pas un refus : l'empreinte attrape aussi une écriture **ailleurs** que dans la table visée (un compteur, un journal, une ligne de paiement).
- Un seul fichier, une attaque lisible par règle : le correcteur et le groupe retrouvent l'attaque sans parcourir 20 fichiers.

**Écarté :**
- Pointer seulement vers les tests existants (option écartée par le groupe) : ils sont dispersés, et tous ne vérifient pas que la base est intacte.
- Relire seulement la ligne visée (option écartée) : une écriture dans une autre table passerait.
- Une transaction annulée autour de chaque test : elle masquerait justement les écritures qu'on veut voir.

**Vérifié :**
- Le fichier : 14 tests verts (13 attaques et le témoin). Toute la suite : verte, en une commande (le décompte est dans la preuve).
- **Témoin de l'empreinte** : une ligne insérée dans `restaurants` change l'empreinte.
- **Sabotage 1** (sur une copie de sauvegarde, restaurée ensuite) : empreinte rendue aveugle (une valeur constante). Seul le test témoin tombe ; les attaques restent vertes, ce qui est attendu (elles n'écrivent rien) et montre pourquoi le témoin est nécessaire.
- **Sabotage 2** : `PATCH /v1/users/{id}` écrit le prénom « Pirate » **avant** de valider le corps, puis refuse quand même en 422. Le test d'attaque « règle 6 » tombe (empreinte différente, alors que le 422 est bien renvoyé), avec les 11 tests de l'étape 7 qui relisent le profil.
- **Sabotage 3** : `index.ts` lit `process.env.JWT_SECRET ?? "cle-de-l-autre-poste-0123456789abcdef"` (clé de repli tirée du dépôt). Le test « la vraie API sans clé, ou avec une clé courte » tombe (l'API démarre au lieu de sortir en 1), avec le test « sans clé » de l'étape 9.
- **Sabotage 4** : `index.ts` ignore l'environnement et signe avec cette même clé écrite en dur. Les deux tests de la règle 8 tombent (le jeton forgé avec la clé du dépôt passe, et la vraie clé n'ouvre plus rien), avec les 3 tests de démarrage de l'étape 9.
- Une clé vide ne peut pas servir à signer : WebCrypto la refuse avant tout envoi. Elle a été retirée de la liste de la règle 8 (premier essai en erreur, pas en échec d'assertion).

**Limites assumées :**
- Les intitulés des règles sont ceux du groupe, pas ceux des slides : à vérifier.
- L'empreinte compare l'état de la base, pas les écritures : une écriture annulée avant la réponse (insérer puis supprimer) et l'avancée d'une séquence passent inaperçues. Elle ne voit que la base : un effet hors base (journal, compteur en mémoire) n'est pas couvert. Le compteur anti force brute, en mémoire, change justement pendant l'attaque de la règle 5 : c'est voulu, et testé dans `brute-force.test.ts`.
- La liste des clés de la règle 8 est tenue à la main (celles relevées par la preuve de l'étape 9, plus `changeme` et `secret`) : une clé ajoutée au dépôt demain n'y sera pas d'office. La règle 8 prouve qu'une clé connue du dépôt n'ouvre pas l'API ; l'absence de secret dans l'historique est prouvée par le script de l'étape 9, pas par un test.
- Les attaques passent par `app.request` (en mémoire), pas par le réseau : le proxy, TLS et l'adresse IP réelle ne sont pas testés.

**Revue de code de la PR #26 (corrections avant fusion) :**
- La règle 8 montait sa propre API avec `createApp` : elle ne passait jamais par `src/index.ts`, seul endroit où une clé de repli pourrait se cacher, et ne pouvait donc pas tomber. Elle lance maintenant le vrai point d'entrée (sabotages 3 et 4).
- Les règles 1 et 5 ne vérifiaient pas que le compte visé avait été créé : si l'inscription échouait, l'attaque visait un inconnu et passait sans rien prouver. L'inscription doit maintenant répondre 201.
- La liste des clés n'était pas « toutes les clés du dépôt » : complétée, et présentée comme tenue à la main.
- Le titre du test de la règle 4 annonçait un rôle « déclaré » qui n'était pas envoyé : renommé.
- Le script de preuve s'arrêtait sans rien dire si les tests plantaient, et comptait mal un test ignoré ou en échec. Il affiche maintenant le code de sortie d'abord, marque « ÉCHEC » ou « ignoré », et sort en 1 (« PREUVE EN ÉCHEC ») si une attaque passe. Essayé avec le sabotage 4 : « refusées comme attendu : 11 » sur 13.

**Preuve de l'étape 11** (`preuves/bloc2/etape-11/`, `bash preuves/bloc2/etape-11/capturer.sh > preuves/bloc2/etape-11/captures.txt`, sans API lancée ; images `capture-1.png` et `capture-2.png` par `bash preuves/bloc2/images.sh`). Le script lance `bun run test` avec le rapport JUnit de Bun en plus, ce qui donne la liste des tests quel que soit le terminal : (A) la commande unique, son décompte, son code de sortie 0 et les tests réussis par fichier ; (B) les attaques de `attacks.test.ts`, groupées par règle, chacune « ok » (refusée comme attendu), puis le total : 13 attaques sur 9 règles, toutes refusées. Le rapport JUnit, qui contient le nom de la machine, reste dans un dossier temporaire.

## D41 – L'écran d'autorisation : pages et redirections (bloc 2, étape 12, bonus)
**Question de l'énoncé : quelles pages, quelles redirections ?**

**Choix (groupe) :** **OAuth 2 simplifié, flux « code d'autorisation »** (RFC 6749, section 4.1), **sans PKCE ni jeton de rafraîchissement**. Le client tape son mot de passe sur une page **servie par Miamzy**, jamais chez l'application ; l'application ne reçoit dans le navigateur qu'un **code** à usage unique, qu'elle échange ensuite contre un jeton **de serveur à serveur**, avec son secret.

| Étape | Qui | Requête | Réponse |
|---|---|---|---|
| 0. Enregistrer l'application (une fois) | un administrateur, sur la machine | `bun run oauth:register "<nom>" <redirect_uri>` | `client_id` et `client_secret`, affichés une seule fois |
| 1. La page | le navigateur du client, envoyé par l'application | `GET /v1/oauth/authorize?client_id=…&redirect_uri=…&state=…&scope=orders:read` | 200 : « **<application> souhaite lire vos commandes** », e-mail, mot de passe, **Refuser** / **Autoriser**. Application inconnue, désactivée ou adresse de retour différente : **page d'erreur 400, sans redirection** |
| 2a. Refuser | le navigateur | `POST /v1/oauth/authorize` (formulaire, `decision=deny`) | **302** vers `redirect_uri?error=access_denied&state=…`, aucun accord |
| 2b. Autoriser | le navigateur | `POST /v1/oauth/authorize` (`decision=allow`, e-mail, mot de passe) | **302** vers `redirect_uri?code=…&state=…` ; mauvais identifiants : la page revient en **401**, sans redirection ; compte bloqué : **429** ; compte non client : **403** |
| 3. Échanger le code | le serveur de l'application | `POST /v1/oauth/token` (formulaire : `grant_type=authorization_code`, `code`, `redirect_uri` ; l'application s'authentifie par `Authorization: Basic` **ou** par `client_id` et `client_secret` dans le formulaire) | **200** `{access_token, token_type: "Bearer", expires_in: 3600, scope: "orders:read", user_id}` ; sinon **400** `INVALID_CLIENT` ou `INVALID_GRANT` |
| 4. Lire | le serveur de l'application | `GET /v1/users/{user_id}/orders`, `Authorization: Bearer <jeton délégué>` | **200** : les commandes de CE client ; un autre client : 404 ; toute autre route : 403 |

**L'application enregistrée** (table `oauth_clients` : `id`, `name`, `redirect_uri`, `secret_hash`, `created_at`). Script d'administration local, même convention que `partner:issue` (D37 révisé : déclaré dans `apps/api/package.json`, la racine fait `cd apps/api && bun run oauth:register`). Il écrit `client_id=…` et `client_secret=…` sur la sortie standard, une seule fois ; le secret (32 octets aléatoires) n'est gardé que **haché avec Argon2id**, le hachage des mots de passe (D15). L'adresse de retour est contrôlée à l'enregistrement (`redirectUriProblem`) : `https`, ou `http` seulement sur `localhost`, ni fragment (RFC 6749, 3.1.2), ni identifiants, ni espace ; deux `CHECK` en base le redisent (adresse web sans `#`, nom de 1 à 100 caractères visibles). Vérifié à la main : sans argument, `http://evil.example/cb`, une adresse avec `#`, un nom fait d'espaces → code 2 et message, rien d'écrit.

**L'adresse de retour est comparée au caractère près** à celle enregistrée : ni préfixe, ni sous-domaine, ni `/` ajouté, ni paramètre. Sinon n'importe qui fabriquerait un lien Miamzy qui renvoie le client, et son code, vers un site piégé (redirection ouverte). Elle est vérifiée sur la page **et revérifiée** à l'envoi du formulaire : les champs cachés viennent du navigateur. La page d'erreur ne contient ni lien ni redirection : l'adresse reçue n'est pas une adresse de confiance.

**La page** : HTML statique servi par l'API, **sans aucun script**. Le texte est inséré avec `html` de `hono/html` (fourni par Hono 4.13.19, aucune dépendance ajoutée), qui **échappe** `<`, `>`, `&`, `"` et `'` : le nom de l'application (choisi par celui qui l'enregistre), l'e-mail réaffiché et le `state` (choisi par l'application) ne peuvent pas devenir du code. En-têtes sur chaque réponse, redirections comprises (`setPageHeaders`, `src/consent-page.ts`) :
- `Content-Security-Policy: default-src 'none'; style-src 'sha256-…'; form-action 'self' <origine de l'adresse de retour>; frame-ancestors 'none'; base-uri 'none'`. Seule la feuille de style de la page s'applique, par son empreinte (pas de `unsafe-inline`). `form-action` contient l'origine de l'application parce que Chrome applique cette règle aussi à la **redirection** qui suit l'envoi du formulaire : avec `'self'` seul, le 302 vers l'application serait bloqué (règle de CSP niveau 3 ; **non rejoué** dans un navigateur : la preuve envoie le formulaire avec `curl`, Chrome n'affiche que la page).
- `X-Frame-Options: DENY` (et `frame-ancestors 'none'`) : **anti-clickjacking**, aucun site ne peut afficher la page dans un cadre transparent sous un faux bouton.
- `Cache-Control: no-store` (page avec l'e-mail, redirection avec le code), `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`.
- « Autoriser » est le premier bouton du formulaire (la touche Entrée l'actionne), affiché à droite ; « Refuser » porte `formnovalidate` (refuser n'exige ni e-mail ni mot de passe).

**Le mot de passe passe par le garde de l'étape 6.** La vérification de `POST /v1/tokens` (compteurs par compte et par IP, hash leurre, journal sans e-mail ni mot de passe, D27 et D28) est sortie dans `src/credentials.ts` (`checkCredentials`) et appelée par les deux routes, avec **la même instance** de garde, créée une fois dans `createApp`. Les échecs sur la page et sur la connexion s'additionnent : sinon la page serait une seconde porte pour essayer des mots de passe. Mauvais identifiants : la page revient (401) avec le message générique « E-mail ou mot de passe incorrect. », l'e-mail réaffiché, jamais le mot de passe, **sans redirection** (l'application n'apprend même pas qu'un essai a échoué). Blocage : la page le dit, avec le `Retry-After` de la connexion (429). Un livreur ou un admin : 403, « Seul un compte client peut autoriser… », aucun accord.

**CSRF : pas de champ caché, justifié.** Une attaque CSRF utilise une autorité **ambiante** : le cookie de session que le navigateur joint tout seul à une requête forgée par un autre site. Cette API n'a ni cookie ni session : le formulaire porte lui-même les identifiants. Un `POST` forgé sans le mot de passe du client reçoit 401 ; un « Refuser » forgé ne fait que renvoyer `error=access_denied` à l'application enregistrée. Le risque qui reste est le « login CSRF » : un site piégé fait envoyer par le navigateur de la victime les identifiants **de l'attaquant**, et l'application reçoit un code pour le compte de l'attaquant. C'est le rôle du `state` (RFC 6749, 10.12), vérifié par l'application au retour ; le contrat le rend **obligatoire** (1 à 500 caractères visibles).

**Le code** : 32 octets aléatoires (base64url, 43 caractères), gardé en base **par son empreinte SHA-256 seulement** (table `oauth_codes` : `code_hash` unique, `grant_id`, `expires_at`, `used_at`, `created_at`). SHA-256 et non Argon2 : on retrouve la ligne **par** l'empreinte (il faut un calcul sans sel), et 2²⁵⁶ valeurs ne se devinent pas, même avec un calcul rapide. **60 secondes** de validité (le temps d'une redirection). L'échange (`redeemCode`, `src/oauth.ts`) se fait dans une transaction, la ligne du code verrouillée (`FOR UPDATE`) : deux échanges simultanés passent l'un après l'autre, le second voit `used_at`. Ordre des contrôles : l'application et son secret d'abord (`INVALID_CLIENT`, le code n'est pas regardé, donc pas « brûlé » par qui l'aurait volé sans le secret) ; l'adresse de retour (`INVALID_GRANT`) ; puis le code : inconnu, d'une autre application (non consommé), déjà utilisé, expiré, ou accord retiré entre-temps → `INVALID_GRANT`. **Un code présenté une seconde fois retire l'accord** (RFC 6749, 4.1.2) : quelqu'un d'autre l'a peut-être, et le jeton déjà émis avec lui est refusé dès la requête suivante (D42).

**Le jeton délégué** : un JWT signé comme les autres (même clé, `HS256`, même vérification, D17 et D20).

| Champ | Valeur | Pourquoi |
|---|---|---|
| `sub` | id de l'**accord** (`oauth_grants`) | Ce qui se retire (D42), comme `sub` = id de la ligne `partners` (D37). Un code qui lirait `sub` comme un id de compte ne trouverait aucun compte. |
| `role` | `delegate` | Rôle du code seulement, comme `partner` : ajouté à `ROLES`, pas à l'enum `user_role`. Le compilateur a obligé à le traiter dans le `switch` exhaustif de `ownOrders` : il n'y voit rien (`false`). |
| `scope` | `orders:read` | Ce qu'il autorise (D38). |
| `userId` | le client | Les commandes de qui. Dans le code : `auth.ownerId` ; `auth.userId` reste le `sub`. |
| `iat`, `exp` | dates | **1 heure** (`DELEGATE_TTL_SECONDS`). |

`verifyAccessToken` contrôle la forme : un jeton `delegate` sans `userId` UUID ou sans portée, ou un jeton de compte qui porterait un `userId` → 401 `UNAUTHENTICATED`. **1 heure** : le retrait est immédiat (relecture de l'accord, D42), la durée ne borne qu'un jeton oublié ; plus que les 15 minutes d'un compte (D19) parce que l'application est un serveur qui ne retape pas de mot de passe, beaucoup moins que les 30 jours d'un partenaire (D37) parce que, sans jeton de rafraîchissement, l'application redemande de toute façon l'accord au client, et qu'un jeton volé vaut moins longtemps si la relecture venait à être retirée.

**Une route dédiée, pas `GET /v1/orders`.** Selon la règle des portées (D38), une opération qui déclare `x-scopes` exige un jeton qui en porte une : ajouter `x-scopes: [orders:read]` à `listOrders` la fermerait aux comptes clients ; ajouter `delegate` à ses rôles sans `x-scopes` la laisserait fermée au jeton délégué. `GET /v1/users/{id}/orders` (`listDelegatedOrders`, `x-roles: [delegate]`, `x-scopes: ["orders:read"]`) garde les deux règles sans exception, et suit le modèle de la route partenaire : le client vient du jeton, l'`{id}` doit le désigner, un autre donne **404 `USER_NOT_FOUND`**, même corps qu'un compte inexistant (D24). La réponse de `POST /v1/oauth/token` donne `user_id`, pour que l'application sache quelle adresse appeler. Schéma `Order` réutilisé : ce sont les commandes du client lui-même ; ni e-mail, ni téléphone, ni livreur.

**Toute autre route : 403.** Chaque opération privée déclare déjà 403 depuis la 2.5.0 (D38), sinon le garde-fou des réponses transformerait le refus en 500 ; les trois nouvelles opérations privées aussi. Testé sur douze routes (créer, payer et dix autres).

**Contrat 2.6.0 (additif).** Six opérations : trois publiques (`showConsentPage`, `submitConsent`, `exchangeAuthorizationCode`) et trois privées (`listDelegatedOrders`, puis `listGrants` et `revokeGrant`, D42). Les deux `POST` reçoivent un **formulaire** `application/x-www-form-urlencoded` : c'est ce qu'envoie un navigateur, et ce qu'attend la RFC pour l'échange du code ; pour la même raison, les champs de l'échange et de sa réponse sont en **snake_case** (`access_token`, `client_id`…), exception assumée à la règle camelCase, pour qu'une bibliothèque OAuth ordinaire puisse appeler la route. Les **erreurs** gardent le format unique du projet (D6), `{"error": {"code": "INVALID_GRANT", …}}`, et non celui de la RFC (`{"error": "invalid_grant"}`) : un seul format dans toute l'API. Le code a suivi :
- `src/contract.ts` lit un corps JSON **ou** un formulaire, et retient pour chaque statut ses **types de média** ; un paramètre peut reprendre un schéma partagé (`$ref`).
- `readForm()` (`src/http.ts`) : 400 `INVALID_FORM` si ce n'est pas un formulaire ou si un champ est répété (on ne choisit pas en silence lequel garder), puis le schéma du contrat (422). Les champs passent par une `Map` : un champ `__proto__` reste un champ ordinaire, refusé par le contrat.
- **Le garde-fou des réponses sait contrôler une page** : `checkResponseMediaType` vérifie, pour **toute** réponse, que le statut est déclaré et que son type de média aussi (`text/html`, `application/json`), ou qu'une réponse sans corps (302, 204) correspond à un statut qui n'en décrit pas. Le corps JSON est comparé à son schéma comme avant ; le corps d'une page ne l'est pas (un document HTML n'a pas de schéma). Avant, une réponse non JSON n'était pas contrôlée du tout.

**Parce que :**
- Le mot de passe n'est tapé que chez Miamzy ; l'application ne voit ni le mot de passe, ni (dans le navigateur) le jeton : seulement un code de 60 secondes, inutile sans son secret.
- L'égalité exacte de l'adresse de retour ferme la redirection ouverte, la faille la plus courante des écrans d'autorisation.
- Les deux portes qui vérifient un mot de passe ont un seul gardien.

**Écarté :**
- **Jeton affiché sur la page** (le client le copie dans l'application) : option écartée par le groupe. Le jeton passe par l'écran, le presse-papiers, parfois une capture ; l'application ne prouve pas qu'elle est celle qui l'a reçu.
- **Jeton court sans table d'accords** : option écartée par le groupe. Rien à lister, et un retrait attendrait l'expiration du dernier jeton (D42).
- **PKCE et jeton de rafraîchissement** : hors périmètre. PKCE protège une application **sans** secret (mobile, page web seule) dont le code serait intercepté ; ici l'application est un serveur qui a un secret. Le rafraîchissement demanderait une table et une route de plus.
- **Flux implicite** (jeton dans le fragment de l'adresse) : abandonné par OAuth 2.1, le jeton passerait par le navigateur.
- **Réutiliser `GET /v1/orders`** : voir plus haut, il faudrait une exception à la règle des portées.
- **Une session (cookie) pour la page** : elle apporterait justement le CSRF et la gestion de session ; pour un accord ponctuel, le mot de passe dans le même formulaire suffit.
- **Un champ caché anti-CSRF** : rien d'ambiant à protéger (voir plus haut).
- **Le format d'erreur de la RFC** : deux formats d'erreur dans la même API (D6).

**Vérifié** (`test/oauth.test.ts`, sections D41, 31 tests) :
- la page : 200, `text/html`, « **Stats Repas** souhaite lire vos commandes », Refuser et Autoriser, aucun `<script>` ; en-têtes `X-Frame-Options: DENY`, `Cache-Control: no-store`, CSP avec `default-src 'none'`, `frame-ancestors 'none'`, `form-action 'self' https://stats.example`, empreinte de style, sans `unsafe-inline` ;
- échappement : une application nommée `<script>alert("pirate")</script>`, un `state` et un e-mail piégés → aucun `<script` dans la page ; témoin : le nom y est, échappé ;
- application inconnue, adresse de retour étrangère, avec `/` ajouté, avec un paramètre, sous-domaine piégé → 400, page d'erreur, **aucun en-tête `Location`**, aucun formulaire ; formulaire au champ caché modifié (Autoriser ou Refuser) → 400, sans `Location`, 0 accord ;
- Refuser → `Location` exactement `…/retour?error=access_denied&state=etat-123`, 0 accord, 0 code ;
- mauvais mot de passe et compte inconnu → 401, même message, la page revient, 0 accord ;
- 3 échecs sur `POST /v1/tokens` + 2 sur la page → la page refuse le bon mot de passe (429, `Retry-After: 900`) et la connexion aussi (`LOGIN_LOCKED`) ;
- Autoriser → 302, seuls `code` et `state` ajoutés ; en base, l'accord (client, application, portée, non retiré) et l'empreinte du code (`used_at` nul, 60 s) ; livreur et admin → 403, 0 accord, l'e-mail saisi réaffiché, jamais le mot de passe ;
- l'échange → 200, clés exactes, `Cache-Control: no-store` ; jeton `HS256`, clés `exp, iat, role, scope, sub, userId`, `sub` = id de l'accord, `exp - iat` = 3 600 ;
- code rejoué → 400 `INVALID_GRANT` et accord retiré ; deux échanges simultanés → un 200, un 400 ; code de 61 s → 400, témoin à 59 s → 200 ; code d'une autre application → 400, puis la bonne l'échange (non consommé) ; mauvais secret et application inconnue → même 400 `INVALID_CLIENT`, code non consommé ; autre adresse de retour → 400 ;
- `Authorization: Basic` seul → 200 ; un secret contenant `:`, espace, `+`, `%` et un accent, encodé puis passé en base64 → 200, le même envoyé sans encodage → 400 ; mauvais secret par l'en-tête → le même corps que par le formulaire ; en-tête **et** champs → 400 `INVALID_CLIENT` ; neuf en-têtes illisibles (`Basic` seul, base64 faux, sans `:`, identifiant qui n'est pas un UUID, secret vide, `%zz`, secret de 129 caractères, octets non UTF-8, schéma `Bearer`) → 400 `INVALID_CLIENT`, jamais 500 ; ni en-tête ni champs, ou un seul des deux champs → 400 ; à chaque fois, le code reste échangeable ensuite ;
- entrées piégées, jamais 500 : code inconnu, corps JSON (400 `INVALID_FORM`), champ répété (400), autre `grant_type`, champ inconnu, NUL dans l'e-mail (422), paramètre manquant sur la page (400 JSON) ;
- le jeton délégué lit les 2 commandes de Léa et aucune de Bob, aussi avec l'id en majuscules ; les commandes de Bob → 404, corps identique à un compte inexistant ; créer, payer, et dix autres routes → 403, 0 écriture ; le jeton de compte de Léa, un livreur, un admin, un partenaire sur la route déléguée → 403 ; `userId` réécrit sans re-signer, jeton sans `userId`, sans portée, jeton de compte portant un `userId` → 401 ; témoin : le même contenu bien signé → 200 ;
- garde-fou : `checkResponseMediaType` accepte la page en 200 et la redirection en 302, refuse une page là où le contrat attend du JSON, du JSON là où il attend une page, un 302 non déclaré, une page vide ; monté devant une route, il transforme une redirection non déclarée et un JSON en 500 `CONTRACT_VIOLATION`, témoin : la bonne page passe ;
- enregistrement : adresses acceptées (https, `localhost` en http) et refusées (`javascript:`, http hors `localhost`, fragment, identifiants, relative, espace) ; secret haché `$argon2id$` ; la base refuse une adresse non web ou avec fragment.

**Sabotages** (sur une copie de sauvegarde, restaurée et comparée octet pour octet ensuite) :
- **Contrôle de l'adresse de retour retiré** (`registered()` renvoie l'application sans comparer l'adresse) : 1 rouge, exactement « application inconnue ou adresse de retour modifiée : page d'erreur 400, sans redirection ». Même sabotée, la redirection irait à l'adresse **enregistrée** (`redirectBack` la lit en base) et l'échange compare encore l'adresse : deux barrières de plus, mais la page s'afficherait pour une adresse étrangère, et le test le voit.
- **Usage unique du code retiré** (le bloc `used_at` de `redeemCode`) : 3 rouges, exactement « un code déjà utilisé : 400 INVALID_GRANT, et l'accord est retiré », « deux échanges simultanés du même code : un seul jeton » et « un code rejoué retire l'accord : le jeton déjà émis avec lui est refusé » (D42).
- **Échappement du nom retiré** (`${raw(request.appName)}` dans le titre) : 1 rouge, exactement « tout texte inséré est échappé : un nom d'application <script> n'apparaît jamais brut ».
- **Un garde anti force brute distinct pour la page** (`createLoginGuard` appelé une seconde fois) : 1 rouge, exactement « les échecs sur la page et sur POST /v1/tokens s'additionnent : même garde anti force brute ».

**Revue de code de la PR #27 (corrections avant fusion) :**
- **L'échange accepte `Authorization: Basic`** (RFC 6749, 2.3.1), la méthode qu'une bibliothèque OAuth essaie en premier. `client_id` et `client_secret` deviennent facultatifs dans le formulaire (contrat 2.6.0 modifié sur place : il n'est pas encore dans `main`). L'en-tête vaut `Basic base64(client_id:client_secret)`, chaque valeur **encodée comme un formulaire avant le base64** : c'est ce qui permet un `:` dans le secret, coupé au **premier** `:` (`parseBasicAuth`, `src/oauth.ts`). Une seule méthode à la fois : avec les deux, il faudrait choisir laquelle croire, et une erreur de l'application passerait inaperçue. Les deux à la fois, aucune, un seul des deux champs, ou un en-tête illisible : 400 `INVALID_CLIENT`, avec un message qui dit quoi corriger ; tout en-tête `Authorization` sur cette route compte comme une tentative Basic. Un identifiant qui n'est pas un UUID est refusé avant la base, un secret de plus de 128 caractères avant Argon2 : les mêmes bornes que le contrat pose sur les champs du formulaire. Le middleware `authenticate`, qui ne lit que `Bearer`, note l'en-tête comme illisible sans rien refuser : une opération publique ne lit pas cette note.
- **La page 403** (compte livreur ou admin) réaffiche l'e-mail saisi, comme les pages 401 et 429 : le client voit avec quel compte il a essayé. Jamais le mot de passe.
- Une application désactivée (`oauth:revoke`, D42) n'existe plus pour la page (400 sans redirection) ni pour l'échange (400 `INVALID_CLIENT`, le même corps qu'une application inconnue).

**Limites assumées :**
- **Pas de PKCE** : le parcours suppose une application **serveur**, qui garde un secret. Une application mobile ou une page web seule ne le pourrait pas.
- **Les erreurs d'avant l'identification de l'application restent en JSON** : paramètre manquant ou invalide (dont une autre portée que `orders:read`, que la RFC renverrait à l'application en `invalid_scope`), formulaire illisible, limite globale de requêtes (429 du TP 1). Un client qui suit un lien cassé voit du JSON, pas une page.
- **Le login CSRF** n'est arrêté que si l'application vérifie son `state` : Miamzy l'exige et le renvoie, mais ne peut pas le vérifier à sa place.
- **Partenaire et application déléguée partagent la portée `orders:read`** : entre la route partenaire et la route déléguée, seul le rôle les sépare (une barrière, au lieu des deux de D38). Une portée distincte (`own_orders:read`) rétablirait la seconde ; écartée pour garder la portée que donne l'énoncé.
- Le journal de connexion ne dit pas par quelle porte (connexion ou page) un échec est arrivé : même ligne `[connexion] échec`.
- La page est en français seulement.
- L'en-tête `Authorization: Basic` est décrit dans le texte du contrat, pas déclaré comme schéma de sécurité : l'opération resterait sinon « privée » pour `operation()` et `publicOperation()`, qui ne connaissent que le jeton Bearer. Un outil qui lit le contrat ne le propose donc pas de lui-même.
- **Le commit de la question 1** laisse rouge exactement un test, « chaque route du code est au même chemin et à la même méthode dans le contrat, et inversement » : le contrat 2.6.0 déclare déjà les deux routes des accords, montées par le commit de la question 2. Vert ensuite.

## D42 – Retirer son accord à une application (bloc 2, étape 12, bonus)
**Question de l'énoncé : comment le client retire-t-il son accord ?**

**Choix (groupe) :** une table **`oauth_grants`** (`id`, `user_id`, `client_id`, `scope`, `created_at`, `revoked_at` nullable), **deux routes** pour le client, et **une relecture de l'accord à chaque requête d'un jeton délégué**.
- `GET /v1/users/{id}/grants` (`listGrants`, `x-roles: [client]`) : ses accords **actifs**, du plus récent au plus ancien, 100 au plus, chacun `{id, appName, scope, createdAt}`. **Un accord par application** : autoriser à nouveau une application déjà autorisée réutilise l'accord actif et n'émet qu'un nouveau code (revue de la PR #27, plus bas). Son propre id seulement : l'id d'un autre donne **404 `USER_NOT_FOUND`**, comme un compte inexistant (D24).
- `DELETE /v1/users/{id}/grants/{grantId}` (`revokeGrant`) : **204**, `revoked_at = now()` sur **cette** ligne. L'accord d'un autre client et un accord inconnu donnent le même **404 `GRANT_NOT_FOUND`** : la condition `user_id = <client du jeton>` est dans la requête SQL. Rejouer répond encore 204 et garde la date du premier retrait.
- **Relecture** : le middleware `authenticate` (`src/auth.ts`) reçoit maintenant deux vérifications, `partnerIsActive` (D39) et `grantIsActive`. Pour un jeton `delegate`, après la signature : `SELECT 1 FROM oauth_grants g JOIN oauth_clients c ON c.id = g.client_id WHERE g.id = <sub> AND g.user_id = <userId> AND g.revoked_at IS NULL AND c.revoked_at IS NULL` (la jointure vérifie aussi que l'application n'est pas désactivée, revue de la PR #27). Accord retiré ou inconnu, application désactivée → **401 `TOKEN_REVOKED`** (« Le client a retiré son accord à cette application : ce jeton n'est plus valable. »), sur toute route, avant le contrôle du rôle. La condition sur `user_id` refuse aussi un jeton qui associerait l'accord d'un client aux commandes d'un autre (il faudrait la clé pour le signer).
- Seul le rôle `client` gère ses accords : un livreur ou un admin reçoit 403, un jeton délégué aussi (il ne peut ni lister ni retirer les accords, pas même le sien).
- La ligne n'est jamais supprimée : on sait à quelle application l'accès avait été donné, et quand il a été retiré. Un code rejoué retire aussi l'accord (D41).

**Migration :** `20261214200000_oauth`, additive (trois tables neuves, rien n'est modifié). SQL produit par `prisma migrate diff` (lecture seule) puis complété à la main par six `CHECK` que Prisma ne modélise pas : nom d'application visible et de 100 caractères au plus, adresse de retour web sans fragment, portée connue (`orders:read`), retrait postérieur à l'accord, expiration postérieure à la création du code, usage postérieur à sa création. Clés étrangères `ON DELETE RESTRICT` explicites ; index `(user_id, id DESC)` pour la liste, `client_id`, `grant_id`, et `code_hash` unique. Appliquée à la base de développement par `bun run db:migrate` (`migrate deploy`) ; `bun run --filter @miamzy/api db:drift` : « No difference detected ». Les trois tables sont ajoutées au `TRUNCATE` du seed et de `resetDb` : `oauth_grants` référence `users`, PostgreSQL refuserait sinon de vider la table des comptes. Puis `20261215090000_oauth_clients_revoked` (revue de la PR #27), additive elle aussi, la première étant déjà appliquée : colonne `oauth_clients.revoked_at` nullable (ligne produite par `prisma migrate diff`) et `CHECK` écrit à la main `oauth_clients_revoked_after_created` (`revoked_at IS NULL OR revoked_at >= created_at`). Appliquée par `bun run db:migrate`, `db:drift` : « No difference detected ».

**Parce que :**
- Comme pour le partenaire (D39), c'est la seule façon de retirer **un** accès avant l'expiration d'un JWT sans changer la clé, donc sans toucher aux autres applications ni aux comptes.
- Le coût est borné : une lecture par clé primaire, **seulement** pour les jetons délégués. Les comptes gardent le choix de D18.
- Lister avant de retirer : le client voit à qui il a donné accès, et retire celui-là sans toucher aux autres.

**Écarté :**
- **Jeton court sans table d'accords** (option écartée par le groupe) : rien à lister, et le retrait attendrait l'expiration.
- Une liste de jetons révoqués (`jti`), changer `JWT_SECRET` : mêmes raisons qu'en D39.
- Supprimer la ligne : on perdrait la trace de l'accord, et ses codes la référencent.
- `POST …/grants/{grantId}/revoke` : un verbe dans l'adresse (même raison qu'en D26).
- 404 au second `DELETE` : un client qui rejoue après une coupure réseau doit obtenir ce qu'il voulait ; aucune information ne fuit, c'est son propre accord.

**Vérifié** (`test/oauth.test.ts`, section D42, 16 tests) : la liste de Léa contient ses 2 accords actifs (« Autre App » puis « Stats Repas »), clés exactes, ni l'accord de Bob, ni celui qu'elle a retiré ; la liste de Bob demandée par Léa → 404, corps identique à un compte inexistant ; **retrait → 204 sans corps, puis le jeton de cette application → 401 `TOKEN_REVOKED` sans donnée, alors que le jeton de l'autre application de Léa → 200** et son compte → 200 ; en base, un seul `revoked_at` posé ; l'accord de Bob retiré par Léa → 404 `GRANT_NOT_FOUND` (même corps qu'un accord inconnu), par l'adresse de Bob → 404 `USER_NOT_FOUND`, son accord intact ; retirer deux fois → 204, même date ; livreur et admin → 403 ; jeton retiré sur `POST /v1/orders` → 401 (pas 403), 0 commande ; code rejoué → le jeton déjà émis → 401 ; jeton bien signé pour un accord inconnu, ou pour l'accord de Bob avec le `userId` de Léa → 401 `TOKEN_REVOKED` ; espion des requêtes SQL : une requête de compte ne relit pas `oauth_grants`, témoin : deux requêtes déléguées la relisent exactement deux fois.

**Sabotage** (sur une copie de sauvegarde, restaurée et comparée ensuite) : retirer `AND revoked_at IS NULL` de `grantIsActive`. Résultat : 3 rouges, exactement « retirer : 204, puis le jeton de cette application est refusé… », « révoqué : 401 sur toute route, avant même le refus du rôle (403) » et « un code rejoué retire l'accord : le jeton déjà émis avec lui est refusé ». Restent verts, et c'est attendu : le jeton d'un accord **inconnu** (la ligne manque, la condition retirée n'y change rien) et l'espion (la lecture a toujours lieu).

**Revue de code de la PR #27 (corrections avant fusion) :**
- **Un accord par application.** Avant, chaque « Autoriser » créait un accord : la liste montrait plusieurs lignes « Stats Repas », et retirer l'une laissait vivre les jetons des autres. `grantWithCode` (`src/oauth.ts`) cherche maintenant l'accord **actif** du même client, pour la même application et la même portée, et ne crée qu'un nouveau code dessus ; il n'en crée un neuf que s'il n'y en a pas (jamais donné, ou retiré). Le client voit une ligne par application, et **un seul `DELETE` coupe tous les jetons de cette application**, puisque tous portent le même `sub`. Deux « Autoriser » simultanés du même client : la transaction verrouille d'abord sa ligne `users` (`FOR UPDATE`), le second attend et trouve l'accord du premier. Un index unique partiel (`… WHERE revoked_at IS NULL`) le garantirait en base, mais Prisma 7 ne le modélise qu'avec une fonction en préversion : sans elle, `db:drift` le signalerait à chaque fois. Le test qui créait un second accord « Stats Repas » pour Léa (la liste) crée maintenant l'accord retiré **avant** l'accord actif. Le plafond de 100 lignes est gardé : il borne maintenant le nombre d'**applications** actives d'un client, et une application ne s'enregistre que par un script d'administration local.
- **Désactiver une application** : `bun run oauth:revoke <client_id>` (`scripts/oauth-revoke.ts`, sur le modèle de `partner:revoke` : code 2 si l'usage est faux, 1 si l'application est inconnue, 0 sinon, « déjà désactivée » au second appel ; déclaré dans `apps/api/package.json`, la racine fait `cd apps/api && bun run oauth:revoke`). Il pose `oauth_clients.revoked_at` ; l'application est refusée partout : `findClient` (page : 400 sans redirection, à l'affichage comme à l'envoi), `authenticateClient` (échange : 400 `INVALID_CLIENT`), `grantIsActive` (tous ses jetons : 401 `TOKEN_REVOKED` dès la requête suivante), et ses accords sortent de la liste du client. Les accords eux-mêmes ne sont pas modifiés : c'est la ligne de l'application qui est relue, par la jointure ajoutée à la relecture. Rien ne la réactive.
- Tests ajoutés : deux autorisations successives → le même `sub`, 1 accord, 2 codes, 1 ligne dans la liste, le `DELETE` → les deux jetons en 401, puis une nouvelle autorisation ouvre un accord neuf ; application désactivée → son jeton 401, celui de l'autre application 200, la liste sans elle, ses accords intacts en base ; sa page et son formulaire → 400 sans `Location`, 0 accord ; son échange, par le formulaire et par l'en-tête Basic, avec un code encore valable → 400 `INVALID_CLIENT`, corps identique à une application inconnue ; deux désactivations → même date, la base refuse une désactivation antérieure à l'enregistrement ; le script lancé pour de vrai (codes 2, 1, 0, puis « déjà désactivée »). L'espion des requêtes SQL reconnaît la nouvelle forme de la relecture.
- **Sabotage** : retirer `AND c.revoked_at IS NULL` de `grantIsActive`. Résultat : 1 rouge, exactement « ses jetons sont refusés dès la requête suivante (401 TOKEN_REVOKED), ceux de l'autre application non, et elle sort de la liste ». Restent verts, et c'est attendu : la page et l'échange (ils passent par `findClient` et `authenticateClient`, pas par la relecture).
- **La preuve de l'étape 12 n'est pas rejouée** : sa sortie ne change pas. Le script n'autorise une seconde fois qu'**après** le code rejoué en E, qui a retiré le premier accord : l'ancien code comme le nouveau ouvrent alors un accord neuf. Il n'utilise ni l'en-tête Basic, ni un compte non client, ni `oauth:revoke` : ces corrections sont prouvées par les tests seulement.

**Limites assumées :**
- Une lecture SQL par requête d'un jeton délégué ; panne de la base → 500 pour lui, comme pour un partenaire (D39).
- Une requête déjà en cours au moment du retrait se termine normalement : le retrait vaut pour la requête **suivante**.
- L'application n'est pas prévenue du retrait (pas d'appel de retour) : elle le découvre au 401 suivant.
- 100 accords listés au plus, sans pagination : comme il n'y a plus qu'un accord actif par application, la limite ne serait atteinte qu'avec plus de 100 applications actives pour un même client (au-delà, les plus anciennes n'apparaîtraient pas, mais resteraient retirables par leur id).
- L'accord unique par application n'est garanti que par le code (verrou sur la ligne du compte), pas par un index unique en base : une écriture faite à la main en SQL pourrait en créer un second.
- Un accord partagé a un revers : un code rejoué retire l'accord (D41), donc coupe **tous** les jetons de l'application pour ce client, pas seulement celui du code rejoué. C'est voulu (le secret de l'application est peut-être compromis), mais l'application doit redemander l'accord.
- Une application désactivée ne se réactive pas : il faut en enregistrer une nouvelle (nouvel identifiant, nouveaux accords).

**Preuve de l'étape 12** (`preuves/bloc2/etape-12/`, `API=http://localhost:3112 bash preuves/bloc2/etape-12/capturer.sh > preuves/bloc2/etape-12/captures.txt`, API lancée avec `RATE_LIMIT_CAPACITY=100000` après `bun run db:migrate` ; `capture-1.png` est la vraie page, ouverte par le script dans Chrome sans interface (`--headless=new`, 900 × 700) ; `capture-2.png` à `capture-4.png` par `bash preuves/bloc2/images.sh`). Le script enregistre une application de preuve (`bun run oauth:register`, secret jamais affiché), crée un compte client de preuve au mot de passe jetable (jamais `DEMO_PASSWORD`) avec 2 commandes, puis :
- **la page** : 200, `text/html`, CSP, `X-Frame-Options: DENY`, `Cache-Control: no-store`, titre « **Stats Repas (preuve)** souhaite lire vos commandes », boutons Autoriser et Refuser, 0 balise `<script>` ; la même adresse dans Chrome (`capture-1.png`) ;
- **Refuser → 302** `…/retour?error=access_denied&state=…`, 0 accord ; **Autoriser → 302** `…/retour?code=<code>&state=…`, un accord en base, le code présent par son empreinte seulement (1 ligne, 0 en clair) ;
- **échange du code → 200**, jeton masqué (`<jeton>`), contenu décodé `sub` (l'accord), `role: delegate`, `scope: orders:read`, `userId`, 3 600 s ; le même code une seconde fois → 400 `INVALID_GRANT` (ce qui retire l'accord : le script refait Autoriser et l'échange) ;
- avec le jeton : **ses commandes → 200** (les 2, autant qu'en base), celles d'un autre client → 404, **créer une commande → 403** (commandes en base inchangées) ;
- le client liste ses accords (200), **retire l'accord → 204** ; **le même jeton → 401 `TOKEN_REVOKED`** ; son compte, lui, → 200.

**Limites de la preuve :**
- Elle laisse dans la base de développement 2 applications « Stats Repas (preuve) », 2 comptes `preuve-e12-…`, leurs 4 commandes et 4 accords, **tous retirés** : la première exécution s'est arrêtée en J (`jq` recevait le corps vide du 204 ; le retrait avait déjà eu lieu), corrigée (J n'affiche que la ligne de statut) puis rejouée. Les secrets, codes et jetons n'ont existé que dans des fichiers temporaires effacés. Un `bun run db:seed` vide ces lignes.
- L'horloge du conteneur PostgreSQL avance d'environ une seconde sur celle de la machine : le `createdAt` d'un accord (heure de la base) paraît postérieur à l'en-tête `Date` de la réponse qui le liste (heure de l'API).
- Le 403 de la création de commande montre la barrière du rôle (« réservée au rôle : client ») ; la barrière de la portée seule est prouvée par les tests (D38), pas par une capture.
