# Journal de prompts

Ce journal retrace l'utilisation de l'assistant de code pendant la réalisation du TP, des premiers choix d'architecture jusqu'à la vérification finale du projet. Il présente les demandes formulées, leur objectif technique et les résultats obtenus dans le dépôt Git.

## Méthode

- **Prompts historiques** : les formulations originales sont conservées telles quelles, fautes de frappe comprises.
- **Prompts reformulés** : certaines demandes ont été reconstituées a posteriori pour distinguer les étapes du développement. Ce ne sont pas des verbatims.
- **Réponses courtes** (« oui », « C ») : la question à laquelle elles répondent est précisée entre crochets.
- **Heures** : exprimées en UTC (ajouter 1 h pour l'heure de Paris en novembre et décembre).
- **Résultats** : les commits cités proviennent de `git log --oneline main`.
- **Bilan** : les rubriques « Ce que l'IA a bien fait » et « Ce qu'on a dû corriger, et pourquoi » s'appuient sur `DECISIONS.md`, l'historique Git et les PR. Les points marqués [à confirmer] ne sont pas prouvés par ces sources : le groupe les vérifie avant le rendu.

**Sources** : sessions Claude Code du 20/11/2026 et du 10/12/2026.

## Vue d'ensemble

| Phase | Date | Prompts | Résultat principal |
|---|---|---|---|
| [Étape 0 : choix techniques et conception](#étape-0--choix-techniques-et-conception) | 20/11, 10:23 à 11:32 | 15 | Contrat OpenAPI 1.0.0, monorepo, PostgreSQL 18, schéma Prisma et seed |
| [Étapes 1 à 8 : développement de l'API](#étapes-1-à-8--développement-de-lapi) | 20/11, 13:50 à 14:37 | 13 | Implémentation progressive des fonctionnalités, branches et PR |
| [Fusion, documentation et revue](#fusion-documentation-et-revue) | 20/11, 14:47 à 15:04 | 5 | PR fusionnées, README simplifié, protection de `main` et revue de code |
| [Vérification avant le rendu](#vérification-avant-le-rendu) | 10/12 | 11 | Contrôle de l'énoncé, journal de prompts, preuves en image et preuve de l'étape 0 |

---

## Étape 0 : choix techniques et conception

**Objectif** : définir la stack technique, poser les premières décisions d'architecture et rédiger le contrat avant de commencer l'implémentation.

### Prompts

| Heure | Prompt historique | Intention |
|---|---|---|
| 10:23 | SOit tres critique sur chaqun de mes choix. Aide moi a rédigée l'étape zéro je droit créer une api, pour le projet : https://ic-etagsolutions.com/cours/web-services/chapitre-1/tp.html . Je comptais partir sur une api en bun+hone pour la simplicité d'implementation | Définir la stack technique envisagée et demander une analyse critique de sa pertinence au regard des contraintes du TP. |
| 11:05 | il faudrait partir sur un logique contract first on construit le code a partir du contrat et pas l'inverse, on faur une base de donnée en postgresql directement via docker, simple a mettre en place et on profite de ses avantages. | Adopter une approche Contract First et choisir PostgreSQL sous Docker. |
| 11:07 | crée d'abord un dossier miamzy dans une logique mono-repo, avec une app "api" | Initialiser le monorepo et y créer l'application API. |
| 11:11 | il faut un dossier docs/ qui porteur le DECISIONS.md, preuves sert a quoi ? | Organiser la documentation technique et clarifier le rôle du dossier de preuves. |
| 11:12 | Postgres 18 pour le departs. reste sur ce qui est demandé alors | Fixer PostgreSQL 18 comme version de référence et s'en tenir aux besoins de l'énoncé. |
| 11:13 | Fait moi le resumé des decisions ? | Faire le point sur les décisions d'architecture prises. |
| 11:19 | SOit critique : id en int pour le primary pour l'index interne et public_id en UUID pour les requete api ? Est vraiment bien ? Prix en centimes. Date en UTC londres et le front affiche en UTC+2 (Paris), Ok pour la création de commande, Ok paiements; Ok on affiche le public_id, ok | Définir les conventions de modélisation : identifiants, prix, dates et commandes. |
| 11:21 | ok pour l'uuid pour id, Quel est le meileur moyen pour gerer les currency en base et pourquoi ? | Comparer les solutions de stockage des devises avant de fixer le modèle. |
| 11:22 | ok, écris D1 dans DECISIONS.md, pour les date je valide la suggestion que tu avais mis. Quand tu a finis attaque le contrat | Formaliser les décisions validées dans `DECISIONS.md` et rédiger le contrat OpenAPI. |
| 11:24 | pour le lint de l'app il faut utiliser biome. | Choisir Biome pour le lint et le formatage. |
| 11:27 | first commit realisé | Signaler la réalisation du premier commit. |
| 11:28 | ajoute prisma au projet pour la gestion de schéma de db et des migrations de db | Intégrer Prisma pour le schéma et les migrations uniquement ; les requêtes de l'API restent en SQL brut (voir `DECISIONS.md`). |
| 11:31 | merde je me suis mal exprime je voulais parler des decisions.md | Rectifier une demande précédente [À PRÉCISER : à quelle demande ce message répond-il ?] pour cibler `DECISIONS.md`. |
| 11:31 | fais le seed | Créer le jeu de données initial. |
| 11:32 | installe hono et commence les routes | Installer Hono et commencer l'implémentation des routes. |

### Résultats

| Commit | Contenu |
|---|---|
| `feaf829` | Contrat OpenAPI 1.0.0 et premières décisions |
| `82ba4d3` | Monorepo, PostgreSQL 18 sous Docker, Biome |
| `3c6627f` | Dépendances épinglées et configuration TypeScript |
| `03076f8` | Schéma Prisma et migration initiale |
| `4e4296d` | Seed : 20 restaurants et 5 000 commandes |

### Bilan

**Ce que l'IA a bien fait**

- **Elle a été critique, comme demandé.** Elle a écarté notre proposition `int` interne + `public_id` UUID (11:19) au profit d'un seul UUIDv7. Raisons : gain invisible à 5 000 lignes, un index et une jointure de plus par route, risque de fuite de l'entier par le curseur (D1).
- **Elle a corrigé notre erreur sur les dates.** « UTC+2 pour Paris » est faux la moitié de l'année, y compris le jour de la démo (10/12 = UTC+1). Choix retenu : UTC en base, zone `Europe/Paris` côté front (D1).
- **Elle a comparé les options avant de choisir.** Pour les montants, `float`, `money` et `numeric` ont été écartés avec leur défaut ; on stocke des centimes en entier avec un code devise ISO 4217 (D1).
- **Elle a vérifié les versions au lieu de suivre `latest`.** Prisma `latest` pointait sur une RC (8.0.0-rc.34) : on a épinglé la stable 7.10.1. TypeScript reste en 5.9.3, car `openapi-typescript` ne fonctionne pas avec TypeScript 7 (D3, D5).
- **Elle a contrôlé le seed.** 0 écart entre le total et la somme des lignes, 0 commande sans ligne. Le script refuse de tourner hors `localhost` (D4).

**Ce qu'on a dû corriger, et pourquoi**

- **La méthode venait de nous.** *Contract first*, PostgreSQL sous Docker (11:05) et Biome (11:24) ont été imposés par le groupe. Pourquoi : c'est le contrat qui doit piloter le code, et la base doit tourner de la même façon sur chaque machine.
- **Le seed datait des commandes dans le futur.** Le décalage aléatoire s'ajoutait aux dates au lieu d'être soustrait. Corrigé, avec un contrôle qu'aucune date n'est future. Pourquoi : une commande future fausse le tri et la pagination.
- **Les scripts racine ne lançaient rien.** `bun --cwd` (syntaxe invalide) affichait l'aide et rendait le code 0. Le défaut existait depuis l'étape 0 et n'a été repéré qu'à l'étape 8 (`9fdf3dd`, D12). Pourquoi c'est grave : un `bun run test` « vert » ne prouvait rien.

---

## Étapes 1 à 8 : développement de l'API

**Objectif** : implémenter progressivement les huit étapes du TP. Chaque fonctionnalité fait l'objet d'une demande distincte, d'une branche dédiée et d'une pull request, pour faciliter le suivi et la validation.

### Prompts

Les prompts ci-dessous sont **reformulés** pour présenter distinctement les demandes successives ; ce ne sont pas des verbatims et ils ne sont pas horodatés individuellement (envoyés entre 13:50 et 14:20).

| Étape | Prompt reformulé | Intention |
|---|---|---|
| 1. Routes | Implémente les cinq routes définies dans le contrat OpenAPI. Respecte le contrat existant et veille à séparer correctement les responsabilités. Prépare une branche et une PR dédiées à cette étape. | Mettre en place les endpoints conformément au contrat. |
| 2. Gestion des erreurs | Passe à la gestion des erreurs. Je veux une structure cohérente pour les réponses d'erreur, avec des messages de validation en français. Vérifie que les différentes erreurs respectent le même format. | Uniformiser les erreurs et la validation de l'API. |
| 3. Pagination | Implémente la pagination des résultats. Fais attention aux performances des requêtes SQL et utilise EXPLAIN ANALYZE pour vérifier les choix effectués. | Mettre en place une pagination performante et vérifier les requêtes. |
| 4. Paiement | Implémente la fonctionnalité de paiement conformément au contrat. Gère notamment les cas où les informations obligatoires sont absentes et prévois des erreurs explicites. | Fiabiliser le traitement des paiements. |
| 5. Protection du profil | Implémente la protection des données du profil. Vérifie qu'aucune donnée sensible ne peut fuiter dans les réponses de l'API et prévois un test permettant de détecter une éventuelle fuite. | Garantir la confidentialité des données exposées. |
| 6. Limitation de débit | Implémente un mécanisme de rate limiting. Il doit être appliqué avant le traitement des routes. Vérifie également que les requêtes refusées ne déclenchent pas inutilement des opérations en base de données. | Protéger l'API contre les sollicitations excessives. |
| 7. Évolution du contrat | Passe à l'évolution de l'API. Fais évoluer le contrat vers la version 1.1.0 avec la gestion des codes promotionnels. Assure-toi de conserver la compatibilité avec la version 1.0.0. | Faire évoluer le modèle métier sans casser la compatibilité. |
| 8. Tests | Termine par la mise en place des tests. Couvre les fonctionnalités principales, les erreurs et les cas limites. Protège la base de test pour éviter toute intervention accidentelle sur la base de développement. Vérifie que les tests détectent effectivement les régressions. | Valider le comportement global de l'API et sa robustesse. |

### Échanges complémentaires

| Heure | Prompt historique | Intention |
|---|---|---|
| 14:20 | oui [question : réécrire les 20 commits non conformes à la règle git, ce qui demande un push --force sur 9 branches empilées ?] | Valider la remise en conformité de l'historique Git. |
| 14:23 | Pour la structure des routes app il faudrait pas faire un dossier par domaine et les separer en service, controlleur, model, etc .. ? | Évaluer une organisation des routes par domaine métier et par couche. |
| 14:26 | Soit très critique | Demander une analyse critique de l'architecture envisagée. |
| 14:29 | C [question : C. ne rien changer, ou A-lite. extraire la règle de prix ?] | Choisir de conserver la structure actuelle. |
| 14:37 | continue | Valider la poursuite du développement. |

### Résultats par étape

| Étape | Branche | Commits et réalisations |
|---|---|---|
| 1. Routes | `etape-1-routes` | `68e80be` : cinq routes pilotées par le contrat ; `155c4ca` : preuves |
| 2. Erreurs | `etape-2-erreurs` | `20094d7` : messages de validation en français ; `120a078` : huit erreurs avec une forme unique |
| 3. Pagination | `etape-3-pagination` | `d828fb3` : requêtes SQL et EXPLAIN ANALYZE |
| 4. Paiement | `etape-4-paiement` | `b64563a` : erreur dédiée lorsqu'un en-tête obligatoire est absent |
| 5. Profil | `etape-5-profil` | `4d2bf65` : détecteur de fuite avec témoin positif |
| 6. Débit | `etape-6-debit` | `7ebbad4` : seau à jetons avant les routes ; `32ed736` : preuve que les refus ne touchent pas la base |
| 7. Évolution | `etape-7-evolution` | `ca9d59d` : contrat 1.1.0 ; `8a4e8c2` : table `promo_codes` ; `2dc446b` : code promo à la commande ; `c2684a5` et `80c779d` : champs de remise conditionnels ; `0264c25` : compatibilité 1.0.0 |
| 8. Tests | `etape-8-tests` | `f8f3d08` à `341e2e2` : tests et base de test protégée ; `ea63843` : exécution verte et quatre sabotages ; `7a2d9a2` : stratégie de test dans `DECISIONS.md` |

### Bilan

**Ce que l'IA a bien fait**

- **Des preuves chiffrées et rejouables.** Chaque étape a son script dans `preuves/`. Exemples : la page par défaut ne lit que 21 lignes (`EXPLAIN ANALYZE`) ; sur 200 requêtes, 61 sont acceptées et la base n'est lue que 61 fois ; 5 paiements en parallèle avec la même clé donnent 1 seule ligne.
- **Elle a remis en cause sa propre décision.** Dans la première version des codes promo, les champs de remise étaient toujours présents. Le contrôle de compatibilité a montré qu'une app stricte en 1.0.0 aurait refusé 102 réponses sur 102. La décision a été révisée : 2 refus sur 102 (D11).
- **Elle a signalé un écart avec l'énoncé.** Une clé d'idempotence différente sur une commande déjà payée renvoie 409, alors que l'énoncé dit « nouveau paiement ». Le choix est justifié (éviter le double débit) et reste à valider avec l'enseignant (D8).
- **Des tests dont on a prouvé l'utilité.** 44 tests, puis 4 sabotages : on retire une protection et on vérifie **quel** test passe au rouge (D12).
- **Une critique utile de l'architecture.** Elle a analysé notre idée « un dossier par domaine, service/contrôleur/modèle » (14:23) et proposé trois options. Nous avons gardé la structure actuelle (option C, 14:29).

**Ce qu'on a dû corriger, et pourquoi**

- **Les messages de commit étaient hors convention.** 20 commits en français, au format « … (étape n) ». Il a fallu réécrire l'historique avec un `push --force` sur 9 branches empilées (14:20). Les anciennes versions sont gardées dans `backup/pre-rewrite/*`. Pourquoi : la règle Git n'avait pas été appliquée dès le premier commit.
- **Une fausse preuve de sabotage.** Le premier sabotage « fuite » écrivait dans une propriété jamais lue, et c'est un test sans rapport qui cassait. Pourquoi c'est grave : compter les tests rouges ne suffit pas, il faut vérifier lesquels échouent (D12).
- **Une suppression de code promo mal gérée.** Prisma générait `ON DELETE SET NULL` : supprimer un code promo aurait laissé des remises sans code. Passé en `onDelete: Restrict`.
- **Le limiteur cassait les scripts de preuve.** Les scripts des étapes 1 à 5 dépassent 60 requêtes et recevaient des 429. On les relance avec `RATE_LIMIT_CAPACITY=100000` (D10).
- **Un test bloqué sans message.** `expect(sql\`…\`).rejects` n'attend pas correctement une requête Bun SQL. Il faut l'envelopper dans une fonction `async` (D12).

---

## Fusion, documentation et revue

**Objectif** : intégrer les pull requests dans `main`, améliorer la documentation et sécuriser la branche principale.

### Prompts

| Heure | Prompt historique | Intention |
|---|---|---|
| 14:47 | Donc je valide les 8 pr et les merge sur main puis je créer les pr de corrections ? | Vérifier la stratégie d'intégration des huit pull requests. |
| 14:51 | J'ai merge les pr mais commentelle sont pas sur main ? | Comprendre le comportement des branches et des PR empilées. |
| 14:58 | Le readme est bad long. | Simplifier le README pour n'en garder que l'essentiel. |
| 15:00 | protect main banche | Configurer les règles de protection de la branche principale. |
| 15:04 | /code-review | Lancer une revue de code avant la finalisation. |

### Résultats

| Commit | Contenu |
|---|---|
| `43faebd` | README réécrit : installation, utilisation et dépannage |
| `c2dc9b1`, `ae1c9da`, `d2b4ab1` | Guides de contribution pour les humains et les agents, règles par zone |
| `627b068` | README réduit à l'essentiel |

### Bilan

**Ce que l'IA a bien fait**

- **Elle a trouvé pourquoi le code n'était pas sur `main`** (14:51) et l'a ramené en une seule PR (#11).
- **Elle a raccourci le README** en gardant l'essentiel : ce que c'est, comment le lancer, l'utiliser et le tester (PR #12).

**Ce qu'on a dû corriger, et pourquoi**

- **Les PR empilées ont été fusionnées dans le mauvais ordre.** La PR #1 est entrée dans `main` en premier. Les PR #2 à #10 ont ensuite été fusionnées dans leur branche de base, qui était déjà intégrée : rien n'arrivait sur `main`. Il a fallu une PR de rattrapage (#11). Pourquoi : après la fusion d'une PR de la pile, la suivante doit viser `main` (changer sa base, ou supprimer la branche fusionnée pour que GitHub la redirige). Le risque n'a pas été signalé avant la fusion (14:47) [à confirmer].
- **Le premier README était trop long** (`43faebd`). Il a été réduit à l'essentiel (`627b068`).

---

## Vérification avant le rendu

**Objectif** : vérifier la conformité du projet avec l'énoncé, contrôler les choix techniques et préparer les livrables documentaires.

### Prompts

Les heures de cette session n'ont pas été relevées ; les prompts sont donnés dans l'ordre d'envoi.

| # | Prompt historique | Intention |
|---|---|---|
| 1 | Fait moi un resumé de ce qui à été réalisé | Faire un état des lieux des fonctionnalités développées. |
| 2 | Pourquoi avoir choisi du SQL brut plutot qu'un ORM comme Prisma ? | Justifier l'usage du SQL brut pour les requêtes alors que Prisma ne sert qu'au schéma et aux migrations. |
| 3 | Ok donc l'exercice est finit ? Tu n'as rien a suggerer ? | Repérer les oublis éventuels et les améliorations restantes. |
| 4 | tu as fait [extrait collé de l'énoncé : « Ce qui est libre, ce qui ne l'est pas »] ? | Contrôler une exigence précise de l'énoncé. |
| 5 | https://ic-etagsolutions.com/cours/web-services/chapitre-1/tp.html c'est dans la partie 2 | Replacer l'exigence dans la deuxième partie du TP. |
| 6 | Tu as realiser le Le journal de prompts ? | Vérifier la présence du journal parmi les livrables. |
| 7 | C'est bête de dire que prompts.md est à rediger par l'humain tu aurais pu les log dans le fichier et moi les expliquer | Améliorer la traçabilité en séparant le relevé des prompts de leur analyse. |
| 8 | Modifie le Prompt.md pour qu'il soit plus pro part step ? | Structurer le journal de façon professionnelle, étape par étape. |
| 9 | Tu avais fait les capture pour prouver et ajouter dans le repo ? | Vérifier que les preuves sont commitées. |
| 10 | T'as oublié de mettre les chose que l'ia a bien fait et ce qu'on a du corriger et pourquoi | Faire remplir le bilan de chaque phase. |
| 11 | Ajoute des capture image et des prevues texte. | Ajouter une image par étape et la preuve texte manquante de l'étape 0. |

### Bilan

**Ce que l'IA a bien fait**

- **Elle a justifié le SQL brut.** Prisma ne sert qu'au schéma et aux migrations ; les requêtes restent en SQL pour maîtriser l'idempotence (`ON CONFLICT`) et la pagination demandée à l'étape 3 (D3).
- **Elle a extrait les prompts des sessions enregistrées**, mot pour mot, avec l'heure, au lieu de les reconstituer de mémoire.
- **Elle a fait l'inventaire des preuves** : 27 fichiers suivis dans `preuves/`, chacun régénéré par son script.

**Ce qu'on a dû corriger, et pourquoi**

- **Le journal de prompts était laissé vide.** Une règle de `CONTRIBUTING-AGENT.md` interdisait à l'IA d'y écrire. Nous avons retiré cette règle : l'IA relève les prompts, le groupe valide l'analyse. Pourquoi : un relevé à la main aurait été incomplet et moins fidèle.
- **Le bilan était resté vide après la restructuration.** Il a fallu le demander explicitement.
- **Une exigence de l'énoncé a été signalée par nous.** C'est le groupe qui a pointé la partie « Ce qui est libre, ce qui ne l'est pas » après le premier état des lieux [à confirmer].
- **Les preuves n'existaient qu'en texte, et rien pour l'étape 0.** Nous avons demandé une image par étape (`preuves/images.sh`) et une preuve texte de l'étape 0 (D13). Pourquoi : une image se lit plus vite pendant la soutenance. Reste à vérifier si l'énoncé exige des captures d'écran au sens strict.

---

## Conclusion

L'assistant de code a accompagné tout le développement. Le travail s'est organisé autour de décisions techniques documentées, de demandes successives et de validations intermédiaires.

Le découpage en étapes, chacune sur sa branche et sa PR, a permis de suivre l'avancement, de garder un historique Git lisible et de vérifier progressivement la conformité de l'API avec le contrat et l'énoncé. Il a aussi eu un coût : la remise en conformité des messages de commit a demandé un `push --force` sur neuf branches empilées, et la fusion de ces PR empilées a nécessité des vérifications supplémentaires sur `main`.
