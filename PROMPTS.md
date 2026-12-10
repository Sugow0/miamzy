# Journal de prompts — Groupe : [noms à compléter]

Ce journal retrace l'utilisation de l'assistant de code (Claude Code) pendant le TP, étape par étape. Chaque étape suit les trois rubriques de l'énoncé : ce qu'on a demandé à l'IA, ce qu'elle a bien fait, ce qu'on a dû corriger et pourquoi.

## Méthode

- **Prompts cités** : extraits des sessions enregistrées, mot pour mot, fautes de frappe comprises.
- **Demandes reformulées** : pour les étapes 1 à 8, un seul prompt a lancé tout le travail (13:50). Pour lire chaque étape séparément, le groupe a ajouté une demande détaillée reformulée **a posteriori**. Elle est signalée comme telle : ce n'est pas un prompt envoyé.
- **Réponses courtes** (« oui », « C ») : la question à laquelle elles répondent est précisée entre crochets.
- **Heures** : en UTC (ajouter 1 h pour l'heure de Paris en novembre et décembre).
- **Résultats** : les commits cités proviennent de `git log --oneline main`.
- **Bilans** : ils s'appuient sur `DECISIONS.md`, l'historique Git et les PR. Les points marqués [à confirmer] ne sont pas prouvés par ces sources : le groupe les vérifie avant le rendu.

**Sources** : sessions Claude Code du 20/11/2026 et du 10/12/2026.

## Vue d'ensemble

| Section | Date | Résultat principal |
|---------|------|--------------------|
| [Étape 0 : choisir et décrire](#étape-0--choisir-et-décrire) | 20/11, 10:23 à 11:32 | Contrat OpenAPI 1.0.0, monorepo, PostgreSQL 18, schéma Prisma |
| [Étape 1 : les cinq routes qui marchent](#étape-1--les-cinq-routes-qui-marchent) | 20/11, 13:50 à 14:37 | 5 routes pilotées par le contrat, seed de 5 000 commandes |
| [Étape 2 : des erreurs qui disent la vérité](#étape-2--des-erreurs-qui-disent-la-vérité) | 20/11, 13:50 à 14:37 | Une seule forme d'erreur, messages en français |
| [Étape 3 : une liste qui ne déborde jamais](#étape-3--une-liste-qui-ne-déborde-jamais) | 20/11, 13:50 à 14:37 | Curseur, plafond à 100, `EXPLAIN ANALYZE` |
| [Étape 4 : un paiement qu'on peut rejouer](#étape-4--un-paiement-quon-peut-rejouer) | 20/11, 13:50 à 14:37 | `Idempotency-Key`, contrainte `UNIQUE` |
| [Étape 5 : un profil sans fuite](#étape-5--un-profil-sans-fuite) | 20/11, 13:50 à 14:37 | Liste blanche de colonnes, détecteur de fuite |
| [Étape 6 : un compteur à l'entrée](#étape-6--un-compteur-à-lentrée) | 20/11, 13:50 à 14:37 | Seau à jetons avant toute route |
| [Étape 7 : une évolution sans casse](#étape-7--une-évolution-sans-casse) | 20/11, 13:50 à 14:37 | Contrat 1.1.0, codes promo |
| [Étape 8 : le filet de sécurité](#étape-8--le-filet-de-sécurité) | 20/11, 13:50 à 14:37 | 44 tests, 4 sabotages |
| [Historique Git, fusion et revue](#historique-git-fusion-et-revue) | 20/11, 14:20 à 15:04 | Commits remis en conformité, PR fusionnées |
| [Vérification avant le rendu](#vérification-avant-le-rendu) | 10/12 | Preuves en image, journal et synthèse au format de l'énoncé |

---

## Étape 0 : choisir et décrire

### Ce qu'on a demandé à l'IA

| Heure | Prompt cité | Intention |
|-------|-------------|-----------|
| 10:23 | SOit tres critique sur chaqun de mes choix. Aide moi a rédigée l'étape zéro je droit créer une api, pour le projet : https://ic-etagsolutions.com/cours/web-services/chapitre-1/tp.html . Je comptais partir sur une api en bun+hone pour la simplicité d'implementation | Soumettre la pile envisagée à une analyse critique. |
| 11:05 | il faudrait partir sur un logique contract first on construit le code a partir du contrat et pas l'inverse, on faur une base de donnée en postgresql directement via docker, simple a mettre en place et on profite de ses avantages. | Imposer l'approche *contract first* et PostgreSQL sous Docker. |
| 11:07 | crée d'abord un dossier miamzy dans une logique mono-repo, avec une app "api" | Initialiser le monorepo. |
| 11:11 | il faut un dossier docs/ qui porteur le DECISIONS.md, preuves sert a quoi ? | Placer le journal de décisions, comprendre le rôle de `preuves/`. |
| 11:12 | Postgres 18 pour le departs. reste sur ce qui est demandé alors | Fixer PostgreSQL 18, s'en tenir à l'énoncé. |
| 11:13 | Fait moi le resumé des decisions ? | Faire le point sur les décisions prises. |
| 11:19 | SOit critique : id en int pour le primary pour l'index interne et public_id en  UUID pour les requete api ? Est vraiment bien ? Prix en centimes. Date en UTC londres et le front affiche en UTC+2 (Paris), Ok pour la création de commande, Ok paiements; Ok on affiche le public_id, ok | Valider le modèle : identifiants, prix, dates. |
| 11:21 | ok pour l'uuid pour id, Quel est le meileur moyen pour gerer les currency en base et pourquoi ? | Comparer les façons de stocker une devise. |
| 11:22 | ok, écris D1 dans DECISIONS.md, pour les date je valide la suggestion que tu avais mis. Quand tu a finis attaque le contrat | Consigner D1, puis rédiger le contrat. |
| 11:24 | pour le lint de l'app il faut utiliser biome. | Choisir Biome. |
| 11:27 | first commit realisé | Signaler le premier commit. |
| 11:28 | ajoute prisma au projet pour la gestion de schéma de db et des migrations de db | Prisma pour le schéma et les migrations seulement. |
| 11:31 | merde je me suis mal exprime je voulais parler des decisions.md | Rectifier une demande précédente [À PRÉCISER : laquelle ?]. |
| 11:31 | fais le seed | Créer le jeu de données. |
| 11:32 | installe hono et commence les routes | Démarrer les routes. |

**Résultat :** `feaf829` contrat 1.0.0 et premières décisions ; `82ba4d3` monorepo, PostgreSQL 18, Biome ; `3c6627f` dépendances épinglées ; `03076f8` schéma Prisma et migration initiale ; `4e4296d` seed.

### Ce qu'elle a bien fait

- **Elle a été critique, comme demandé.** Elle a écarté notre proposition `int` interne + `public_id` UUID (11:19) au profit d'un seul UUIDv7. Raisons : gain invisible à 5 000 lignes, un index et une jointure de plus par route, risque de fuite de l'entier par le curseur (D1).
- **Elle a corrigé notre erreur sur les dates.** « UTC+2 pour Paris » est faux la moitié de l'année, y compris le jour de la démo (10/12 = UTC+1). Choix retenu : UTC en base, zone `Europe/Paris` côté front (D1).
- **Elle a comparé les options avant de choisir.** Pour les montants, `float`, `money` et `numeric` ont été écartés avec leur défaut ; on stocke des centimes en entier avec un code devise ISO 4217 (D1).
- **Elle a vérifié les versions au lieu de suivre `latest`.** Prisma `latest` pointait sur une RC (8.0.0-rc.34) : on a épinglé la stable 7.10.1. TypeScript reste en 5.9.3, car `openapi-typescript` ne fonctionne pas avec TypeScript 7 (D3, D5).

### Ce qu'on a dû corriger, et pourquoi

- **La méthode venait de nous.** *Contract first*, PostgreSQL sous Docker (11:05) et Biome (11:24) ont été imposés par le groupe. Pourquoi : c'est le contrat qui doit piloter le code, et la base doit tourner de la même façon sur chaque machine.
- **Nous avons recadré le périmètre** (11:12 : « reste sur ce qui est demandé »). Pourquoi : ne pas ajouter ce que l'énoncé ne demande pas.

---

## Étape 1 : les cinq routes qui marchent

### Ce qu'on a demandé à l'IA

> « Il faut faire les étapes 1 à 8 dans l'ordre et le justifier par des commits/pr » (13:50, prompt unique pour les étapes 1 à 8)

| Heure | Prompt cité | Intention |
|-------|-------------|-----------|
| 14:23 | Pour la structure des routes app il faudrait pas faire un dossier par domaine et les separer en service, controlleur, model, etc .. ? | Questionner l'organisation des routes. |
| 14:26 | Soit très critique | Demander une analyse critique. |
| 14:29 | C [question : C. ne rien changer, ou A-lite. extraire la règle de prix ?] | Garder la structure actuelle. |

*Demande détaillée, reformulée a posteriori (pas un prompt envoyé) :* implémente les cinq routes définies dans le contrat OpenAPI, en respectant le contrat existant, sur une branche et une PR dédiées.

**Résultat :** `68e80be` les cinq routes pilotées par le contrat ; `155c4ca` preuves. Branche `etape-1-routes`.

### Ce qu'elle a bien fait

- **Le contrat pilote vraiment le code.** Les validateurs de paramètres, de corps et de réponses sont dérivés du contrat au démarrage : aucun schéma n'est recopié (D5).
- **Elle a contrôlé le seed.** 0 écart entre le total et la somme des lignes, 0 commande sans ligne, et le script refuse de tourner hors `localhost` (D4).
- **Une critique utile de l'architecture.** Elle a analysé notre idée « un dossier par domaine, service/contrôleur/modèle » (14:23) et proposé trois options. Nous avons gardé la structure actuelle (option C, 14:29).

### Ce qu'on a dû corriger, et pourquoi

- **Le seed datait des commandes dans le futur.** Le décalage aléatoire s'ajoutait aux dates au lieu d'être soustrait. Corrigé, avec un contrôle qu'aucune date n'est future. Pourquoi : une commande future fausse le tri et la pagination.

---

## Étape 2 : des erreurs qui disent la vérité

### Ce qu'on a demandé à l'IA

> « Il faut faire les étapes 1 à 8 dans l'ordre et le justifier par des commits/pr » (13:50, prompt unique pour les étapes 1 à 8)

*Demande détaillée, reformulée a posteriori (pas un prompt envoyé) :* une structure cohérente pour les réponses d'erreur, avec des messages de validation en français, et une vérification que toutes les erreurs ont le même format.

**Résultat :** `20094d7` messages de validation en français ; `120a078` huit erreurs, une seule forme. Branche `etape-2-erreurs`.

### Ce qu'elle a bien fait

- **Un seul point de fabrication des erreurs.** Une classe `ApiError` et deux gestionnaires globaux : aucune route ne fabrique son propre corps d'erreur (D6).
- **Une preuve qui compare les formes.** 8 cas d'erreur ; `jq` vérifie que chaque corps a exactement les clés `error.code`, `error.message`, `error.details` (D6).
- **Jamais de 500 pour une entrée client.** JSON illisible et corps vide donnent 400 (D6).

### Ce qu'on a dû corriger, et pourquoi

- **Les messages de validation étaient en anglais.** À l'étape 1, ils venaient tels quels d'Ajv (limite notée dans D5). Ils sont traduits à l'étape 2 (`20094d7`). Pourquoi : le client doit comprendre quoi corriger, et la documentation du projet est en français.

---

## Étape 3 : une liste qui ne déborde jamais

### Ce qu'on a demandé à l'IA

> « Il faut faire les étapes 1 à 8 dans l'ordre et le justifier par des commits/pr » (13:50, prompt unique pour les étapes 1 à 8)

*Demande détaillée, reformulée a posteriori (pas un prompt envoyé) :* pagination des résultats, avec attention aux performances des requêtes SQL, vérifiée par `EXPLAIN ANALYZE`.

**Résultat :** `d828fb3` requêtes SQL et `EXPLAIN ANALYZE`. Branche `etape-3-pagination`.

### Ce qu'elle a bien fait

- **Une preuve que la base ne lit que la page.** `EXPLAIN ANALYZE` : 21 lignes lues pour la page par défaut, 101 pour la page maximale (D7).
- **Un refus plutôt qu'une troncature.** `limit=100000` renvoie 400 : un client doit savoir qu'il n'a pas tout reçu (D7).
- **Elle a signalé un test favorable.** Le cas du gros client ne couvre pas des commandes dispersées dans le temps ; c'est écrit dans les limites (D7).

### Ce qu'on a dû corriger, et pourquoi

- Aucune correction relevée dans `DECISIONS.md` ni dans l'historique Git pour cette étape. La pagination avait déjà été écrite avec les routes de l'étape 1, puisque le contrat la définit.

---

## Étape 4 : un paiement qu'on peut rejouer

### Ce qu'on a demandé à l'IA

> « Il faut faire les étapes 1 à 8 dans l'ordre et le justifier par des commits/pr » (13:50, prompt unique pour les étapes 1 à 8)

*Demande détaillée, reformulée a posteriori (pas un prompt envoyé) :* un paiement conforme au contrat, avec des erreurs explicites quand une information obligatoire manque.

**Résultat :** `b64563a` erreur dédiée pour un en-tête obligatoire absent. Branche `etape-4-paiement`.

### Ce qu'elle a bien fait

- **Les quatre questions du TP traitées.** Qui fabrique la clé, où et combien de temps on la garde, ce que renvoie le second envoi, ce qui se passe sans clé (D8).
- **Une protection qui tient sous la concurrence.** Contrainte `UNIQUE` + `ON CONFLICT` : 5 envois simultanés avec la même clé donnent 1 seule ligne en base (D8).
- **Elle a signalé un écart avec l'énoncé.** Une clé différente sur une commande déjà payée renvoie 409, alors que l'énoncé dit « nouveau paiement ». Le choix est justifié (éviter le double débit) et reste à valider avec l'enseignant (D8).

### Ce qu'on a dû corriger, et pourquoi

- **Un en-tête absent donnait un message générique.** Ajout du code `MISSING_HEADER` avec un message dédié (`b64563a`). Pourquoi : l'énoncé demande un refus clair quand la clé manque.

---

## Étape 5 : un profil sans fuite

### Ce qu'on a demandé à l'IA

> « Il faut faire les étapes 1 à 8 dans l'ordre et le justifier par des commits/pr » (13:50, prompt unique pour les étapes 1 à 8)

*Demande détaillée, reformulée a posteriori (pas un prompt envoyé) :* vérifier qu'aucune donnée sensible ne fuit dans les réponses, et prévoir un moyen de détecter une fuite.

**Résultat :** `4d2bf65` détecteur de fuite avec témoin positif. Branche `etape-5-profil`.

### Ce qu'elle a bien fait

- **Trois barrières indépendantes.** Liste blanche de colonnes dans la requête, `additionalProperties: false` dans le contrat, détecteur sur toutes les réponses (D9).
- **Un détecteur avec témoin positif.** Il retrouve bien le prénom, qui est exposé : il n'est pas muet (D9).

### Ce qu'on a dû corriger, et pourquoi

- Aucune correction relevée dans `DECISIONS.md` ni dans l'historique Git pour cette étape. Le profil était déjà en liste blanche depuis l'étape 1 ; la PR apporte la justification et la preuve.

---

## Étape 6 : un compteur à l'entrée

### Ce qu'on a demandé à l'IA

> « Il faut faire les étapes 1 à 8 dans l'ordre et le justifier par des commits/pr » (13:50, prompt unique pour les étapes 1 à 8)

*Demande détaillée, reformulée a posteriori (pas un prompt envoyé) :* une limitation de débit appliquée avant les routes, sans opération en base pour les requêtes refusées.

**Résultat :** `7ebbad4` seau à jetons avant toute route ; `32ed736` preuve que les refus ne touchent pas la base. Branche `etape-6-debit`.

### Ce qu'elle a bien fait

- **Une preuve falsifiable.** Sur 200 requêtes, 61 acceptées et 139 refusées ; la table `users` est lue 61 fois, pas 200 (D10).
- **La question des 3 serveurs.** Trois remèdes comparés (affinité, limite divisée, compteur partagé), avec une recommandation et ses risques (D10).
- **Le bon algorithme.** Seau à jetons plutôt que fenêtre fixe, qui laisse passer le double de la limite à cheval sur deux fenêtres (D10).

### Ce qu'on a dû corriger, et pourquoi

- **Le limiteur cassait les scripts de preuve.** Les scripts des étapes 1 à 5 dépassent 60 requêtes et recevaient des 429. On les relance avec `RATE_LIMIT_CAPACITY=100000` (D10). Pourquoi : une preuve doit rester rejouable après chaque nouvelle étape.

---

## Étape 7 : une évolution sans casse

### Ce qu'on a demandé à l'IA

> « Il faut faire les étapes 1 à 8 dans l'ordre et le justifier par des commits/pr » (13:50, prompt unique pour les étapes 1 à 8)

*Demande détaillée, reformulée a posteriori (pas un prompt envoyé) :* faire évoluer le contrat vers la version 1.1.0 avec les codes promo, en gardant la compatibilité avec la 1.0.0.

**Résultat :** `ca9d59d` contrat 1.1.0 ; `8a4e8c2` table `promo_codes` ; `2dc446b` code promo à la commande ; `c2684a5` et `80c779d` champs de remise conditionnels ; `0264c25` compatibilité avec la 1.0.0. Branche `etape-7-evolution`.

### Ce qu'elle a bien fait

- **Elle a remis en cause sa propre décision.** Dans la première version, les champs de remise étaient toujours présents. Le contrôle de compatibilité a montré qu'une app stricte en 1.0.0 aurait refusé 102 réponses sur 102. Décision révisée : 2 refus sur 102 (D11).
- **Une règle d'arrondi écrite et testée.** 0,5 vers le haut, calculé en entiers : 4 505 × 10 % = 450,5 → 451 (D11).

### Ce qu'on a dû corriger, et pourquoi

- **Une suppression de code promo mal gérée.** Prisma générait `ON DELETE SET NULL` : supprimer un code promo aurait laissé des remises sans code. Passé en `onDelete: Restrict`. Pourquoi : une commande doit garder la trace de la remise qu'elle a reçue.

---

## Étape 8 : le filet de sécurité

### Ce qu'on a demandé à l'IA

> « Il faut faire les étapes 1 à 8 dans l'ordre et le justifier par des commits/pr » (13:50, prompt unique pour les étapes 1 à 8)

*Demande détaillée, reformulée a posteriori (pas un prompt envoyé) :* des tests sur les fonctionnalités principales, les erreurs et les cas limites, une base de test protégée, et une vérification que les tests détectent les régressions.

**Résultat :** `f8f3d08` à `341e2e2` tests et base de test protégée ; `ea63843` exécution verte et quatre sabotages ; `7a2d9a2` stratégie de test dans `DECISIONS.md`. Branche `etape-8-tests`.

### Ce qu'elle a bien fait

- **Des tests dont on a prouvé l'utilité.** 44 tests, puis 4 sabotages : on retire une protection et on vérifie **quel** test passe au rouge (D12).
- **Une base de test gardée.** `test/setup.ts` refuse de tourner si la base ne finit pas par `_test`, si elle est la base de développement ou si l'hôte n'est pas local (D12).

### Ce qu'on a dû corriger, et pourquoi

- **Une fausse preuve de sabotage.** Le premier sabotage « fuite » écrivait dans une propriété jamais lue, et c'est un test sans rapport qui cassait. Pourquoi c'est grave : compter les tests rouges ne suffit pas, il faut vérifier lesquels échouent (D12).
- **Les scripts racine ne lançaient rien.** `bun --cwd` (syntaxe invalide) affichait l'aide et rendait le code 0. Le défaut existait depuis l'étape 0 et a été corrigé ici (`9fdf3dd`). Pourquoi : un `bun run test` « vert » ne prouvait rien.
- **Un test bloqué sans message.** `expect(sql\`…\`).rejects` n'attend pas correctement une requête Bun SQL. Il faut l'envelopper dans une fonction `async` (D12).
- **Le garde-fou du contrat masquait le détecteur.** Une fuite devenait une 500 avant d'atteindre l'assertion du test. D'où le sabotage 3b, avec `VALIDATE_RESPONSES=false` (D12).

---

## Historique Git, fusion et revue

### Ce qu'on a demandé à l'IA

| Heure | Prompt cité | Intention |
|-------|-------------|-----------|
| 14:20 | oui [question : réécrire les 20 commits non conformes à la règle git, ce qui demande un `push --force` sur 9 branches empilées ?] | Remettre l'historique Git en conformité. |
| 14:37 | continue | Reprendre l'exécution. |
| 14:47 | Donc je valide les 8 pr et les merge sur main puis je créer les pr de corrections ? | Vérifier l'ordre de fusion des PR. |
| 14:51 | J'ai merge les pr mais commentelle sont pas sur main ? | Comprendre pourquoi le code n'est pas sur `main`. |
| 14:58 | Le readme est bad long. | Raccourcir le README. |
| 15:00 | protect main banche | Protéger `main`. |
| 15:04 | /code-review | Lancer une revue de code. |

**Résultat :** PR #1 à #12 fusionnées ; `43faebd` README réécrit ; `c2dc9b1`, `ae1c9da`, `d2b4ab1` guides de contribution et règles ; `627b068` README réduit à l'essentiel.

### Ce qu'elle a bien fait

- **Elle a trouvé pourquoi le code n'était pas sur `main`** (14:51) et l'a ramené en une seule PR (#11).
- **Elle a raccourci le README** en gardant l'essentiel : ce que c'est, comment le lancer, l'utiliser et le tester (PR #12).

### Ce qu'on a dû corriger, et pourquoi

- **Les messages de commit étaient hors convention.** 20 commits en français, au format « … (étape n) ». Il a fallu réécrire l'historique avec un `push --force` sur 9 branches empilées (14:20). Les anciennes versions sont gardées dans `backup/pre-rewrite/*`. Pourquoi : la règle Git n'avait pas été appliquée dès le premier commit.
- **Les PR empilées ont été fusionnées dans le mauvais ordre.** La PR #1 est entrée dans `main` en premier. Les PR #2 à #10 ont ensuite été fusionnées dans leur branche de base, déjà intégrée : rien n'arrivait sur `main`. Il a fallu une PR de rattrapage (#11). Pourquoi : après la fusion d'une PR de la pile, la suivante doit viser `main`. Le risque n'a pas été signalé avant la fusion (14:47) [à confirmer].
- **Le premier README était trop long** (`43faebd`). Il a été réduit à l'essentiel (`627b068`).

---

## Vérification avant le rendu

### Ce qu'on a demandé à l'IA

Les heures de cette session n'ont pas été relevées ; les prompts sont donnés dans l'ordre d'envoi. Les commandes lancées directement dans le terminal (`!`) ne sont pas des prompts et n'apparaissent pas.

| # | Prompt cité | Intention |
|---|-------------|-----------|
| 1 | Fait moi un resumé de ce qui à été réalisé | Faire l'état des lieux. |
| 2 | Pourquoi avoir choisi du SQL brut plutot qu'un ORM comme Prisma ? | Justifier le SQL brut. |
| 3 | Ok donc l'exercice est finit ? Tu n'as rien a suggerer ? | Repérer les oublis. |
| 4 | tu as fait [extrait collé de l'énoncé : « Ce qui est libre, ce qui ne l'est pas »] ? | Contrôler une exigence de l'énoncé. |
| 5 | https://ic-etagsolutions.com/cours/web-services/chapitre-1/tp.html c'est dans la partie 2 | Situer l'exigence dans l'énoncé. |
| 6 | Tu as realiser le Le journal de prompts ? | Vérifier la présence du journal. |
| 7 | C'est bête de dire que prompts.md est à rediger par l'humain tu aurais pu les log dans le fichier et moi les expliquer | Faire relever les prompts par l'IA, le groupe validant l'analyse. |
| 8 | Modifie le Prompt.md pour qu'il soit plus pro part step ? | Structurer le journal par étape. |
| 9 | Tu avais fait les capture pour prouver et ajouter dans le repo ? | Vérifier que les preuves sont commitées. |
| 10 | T'as oublié de mettre les chose que l'ia a bien fait et ce qu'on a du corriger et pourquoi | Faire remplir les bilans. |
| 11 | Ajoute des capture image et des prevues texte. | Ajouter des images et la preuve de l'étape 0. |
| 12 | crée la branche et commit | Commiter sur une branche. |
| 13 | oui crée la pr | Ouvrir la PR #13. |
| 14 | Il manque quoi a completer ? | Comparer le dépôt à l'énoncé. |
| 15 | voici reponse .md [texte de `REPONSES.md` collé, non reproduit ici : partie 1, rédigée par le groupe] | Faire créer `REPONSES.md`. |
| 16 | oui fais les 3 | Lancer les trois corrections proposées. |

**Résultat :** PR #13 : preuve texte de l'étape 0, images par étape, tableau de synthèse dans `DECISIONS.md`, ce journal au format de l'énoncé.

### Ce qu'elle a bien fait

- **Elle a justifié le SQL brut.** Prisma ne sert qu'au schéma et aux migrations ; les requêtes restent en SQL pour maîtriser l'idempotence (`ON CONFLICT`) et la pagination demandée à l'étape 3 (D3).
- **Elle a comparé le dépôt à l'énoncé** (prompt 14) et trouvé ce qui manquait : `REPONSES.md` absent, tableau de synthèse absent de `DECISIONS.md`, format de ce journal, trois images qui ne montraient pas la preuve demandée.
- **Elle a refusé d'écrire `REPONSES.md`** (prompt 15) : la partie 1 se fait sans IA. Le groupe a créé le fichier lui-même.

### Ce qu'on a dû corriger, et pourquoi

- **Le journal de prompts était laissé vide.** Une règle de `CONTRIBUTING-AGENT.md` interdisait à l'IA d'y écrire. Nous l'avons retirée : l'IA relève les prompts, le groupe valide l'analyse. Pourquoi : un relevé à la main aurait été incomplet et moins fidèle.
- **Les bilans étaient restés vides après la première restructuration.** Il a fallu les demander explicitement (prompt 10).
- **Les premières images ne suivaient pas l'énoncé.** Une seule route à l'étape 1, le mauvais cas à l'étape 4, d'autres sections à l'étape 7. Corrigé après relecture de l'énoncé (D13, « Révisé »). Pourquoi : la preuve doit montrer ce que l'énoncé demande, pas ce qui nous semble parlant.
- **Une exigence de l'énoncé a été signalée par nous.** C'est le groupe qui a pointé la partie « Ce qui est libre, ce qui ne l'est pas » après le premier état des lieux [à confirmer].

---

## Conclusion

L'assistant de code a accompagné tout le développement. Le travail s'est organisé autour de décisions techniques documentées, de demandes successives et de validations intermédiaires.

Le découpage en étapes, chacune sur sa branche et sa PR, a permis de suivre l'avancement, de garder un historique Git lisible et de vérifier progressivement la conformité de l'API avec le contrat et l'énoncé. Il a aussi eu un coût : la remise en conformité des messages de commit a demandé un `push --force` sur neuf branches empilées, et la fusion de ces PR empilées a nécessité des vérifications supplémentaires sur `main`.
