# Web services

## Synthèse

| Cas | Type de dégât | Principe | Règle |
|---|---|---|---|
| 1. Les routes de l'intranet | Sécurité | Architecture REST : ressources et verbes HTTP | 1. Des noms dans l'URL, l'action dans le verbe HTTP |
| 2. La place F7 | Prix | Codes de statut HTTP, Problem Details (RFC 9457) | 2. Le code HTTP dit la vérité, le message dit quoi faire |
| 3. La page d'accueil met 9 secondes | Scalabilité | Pagination (`limit`, `cursor`, `max`) | 3. Jamais de liste sans limite |
| 4. Trois dons de 20 € | Prix | Idempotence, en-tête `Idempotency-Key` | 4. Rejouer une requête ne rejoue pas l'effet |
| 5. La fiche du conducteur | Sécurité | Exposition excessive de données, DTO, minimisation (RGPD), OWASP API3:2023 | 5. Ne renvoyer que ce que l'écran affiche |
| 6. La facture de mars | Prix | Rate limiting, quota, 429, `Retry-After` (RFC 6585, OWASP API4:2023) | 6. Un compteur à l'entrée |
| 7. La mise à jour du 3 mars | Prix | Versioning, cassant / non cassant, dépréciation (SemVer, RFC 8594) | 7. On ajoute, on ne casse pas ; sinon, nouvelle version |
| 8. La conversation | Prix | Contrat d'API, OpenAPI 3.1, design-first | 8. Le contrat d'abord, le code ensuite |
| 9. Le test qui dit toujours oui | Prix | Tests d'API, CI à chaque push, pyramide des tests | 9. Ce qui n'est pas testé est déjà cassé |
| 10. Sept lignes, combien de problèmes ? | Tous | Application des règles 1, 2, 3 et 5 | — |

---

## Cas 1 : les routes de l'intranet

| Rubrique | Contenu |
|---|---|
| Problème | Les URL contiennent des actions (`getStudents`, `delete`, `updateNote`) et les verbes HTTP sont mal choisis. Une suppression passe même par un GET. |
| Dégât (sécurité) | Un lien partagé, un robot d'indexation ou un préchargement du navigateur qui ouvre `/getStudentNotes?student=4&delete=true` efface les notes d'un élève sans que personne ne clique sur « supprimer ». |
| Principe | Architecture REST, avec ressources et verbes HTTP (GET, POST, PUT, PATCH, DELETE). |
| Règle 1 | Des noms dans l'URL, l'action dans le verbe HTTP. |
| Danger caché | Un GET doit être une lecture sans effet. Ici il détruit des données, et caches, proxys et robots le déclencheront sans prévenir. |

**Réécriture**

| Action | Route |
|---|---|
| Lister les élèves | `GET /v1/students` |
| Supprimer un élève | `DELETE /v1/students/4` |
| Lister les notes | `GET /v1/notes` |
| Modifier une note | `PATCH /v1/notes/{id}` |
| Notes d'un élève | `GET /v1/students/4/notes` |

---

## Cas 2 : la place F7

| Rubrique | Contenu |
|---|---|
| Problème | L'API répond 200 OK alors que la réservation a échoué. Le front lit le statut et affiche « confirmé ». |
| Dégât (prix) | Deux spectateurs arrivent avec un billet pour le même siège F7. L'un repart furieux, il faut le rembourser et le support est sollicité. |
| Principe | Codes de statut HTTP (2xx, 4xx, 5xx), format d'erreur Problem Details (RFC 9457). |
| Règle 2 | Le code HTTP dit la vérité, le message dit quoi faire. |
| E42 | C'est sans doute « siège déjà pris », mais seul le dev back le sait. Le front, l'utilisateur et le support ne peuvent rien en faire. |

**Réponse attendue**

| Élément | Valeur |
|---|---|
| Statut | `HTTP/1.1 409 Conflict` |
| En-tête | `Content-Type: application/problem+json` |
| `type` | `/errors/seat-taken` |
| `title` | Siège déjà réservé |
| `status` | `409` |
| `detail` | Le siège F7 est déjà pris, choisissez-en un autre. |

---

## Cas 3 : la page d'accueil met 9 secondes

| Rubrique | Contenu |
|---|---|
| Problème | L'endpoint renvoie tout le catalogue en une seule réponse, sans limite. Le catalogue est passé de 40 produits au lancement à 80 000 aujourd'hui, alors que la page d'accueil n'en affiche que 12. |
| Dégât (scalabilité) | On transfère 80 000 produits pour en montrer 12. Les 9 secondes font fuir les clients, et la mémoire du serveur sature dès que le trafic monte. |
| Principe | Pagination (paramètres `limit`, `cursor`, `max`). |
| Règle 3 | Jamais de liste sans limite. |
| Requête | `GET /v1/products?limit=12&cursor=abc` |
| Réponse | `{ "data": [12 produits], "nextCursor": "def" }` : le curseur sert à charger la page suivante. |
| Demande de 500 000 produits | L'API applique son plafond (`max`, par exemple 100) et ne renvoie jamais plus, quoi que demande le client. Elle peut aussi refuser avec un 400 explicite. |

---

## Cas 4 : trois dons de 20 €

| Rubrique | Contenu |
|---|---|
| Problème | Un renvoi réseau rejoue le POST, et chaque envoi crée un nouveau don et un nouveau débit. |
| Dégât (prix) | Léa voulait donner 20 € et trouve trois débits de 20 € sur son relevé. Elle perd 40 €, et la plateforme gère un remboursement et une perte de confiance. |
| Principe | Idempotence (GET, PUT, DELETE idempotents ; POST non), clé d'idempotence (en-tête `Idempotency-Key`). |
| Règle 4 | Rejouer une requête ne rejoue pas l'effet. |

**Solution**

| Moment | Comportement |
|---|---|
| Côté appli | Elle génère un UUID par don et l'envoie dans `Idempotency-Key`, y compris à chaque nouvel essai. |
| Premier envoi | Le serveur ne connaît pas la clé : il traite le don, puis stocke la clé avec la réponse. |
| Deuxième envoi | Le serveur reconnaît la clé et renvoie la réponse stockée, sans débiter à nouveau. |

**Ordre des opérations**

| | Déroulé | Conséquence |
|---|---|---|
| Actuel | Enregistrer le don en base, puis débiter la carte. | Si le débit échoue, la cagnotte affiche un don jamais payé. |
| Correct | Enregistrer le don en statut `pending`, débiter, puis passer à `paid` ou `failed`. | L'état du don reflète toujours le paiement réel. |

---

## Cas 5 : la fiche du conducteur

| Rubrique | Contenu |
|---|---|
| Problème | `GET /v1/drivers/12` renvoie l'objet base de données entier : téléphone, adresse, IBAN, hash du mot de passe, numéro de permis. |
| Dégât (sécurité) | N'importe quel passager récupère l'adresse personnelle et le téléphone de Samir (risque de harcèlement), son IBAN (fraude) et son hash (cassable hors ligne). C'est une violation du RGPD, avec l'amende possible. |
| Principe | Exposition excessive de données, DTO, liste blanche, minimisation (RGPD), OWASP API3:2023. |
| Règle 5 | Ne renvoyer que ce que l'écran affiche. |
| « Le front ne les affiche pas » | La réponse brute se lit dans les DevTools ou avec curl en dix secondes. Masquer à l'affichage ne protège rien : c'est le serveur qui doit filtrer avec un DTO en liste blanche. |

**Classement des champs**

| Visibilité | Champs |
|---|---|
| Visible par tous | `id`, `firstName`, `rating` |
| Réservé au conducteur | `phone`, `homeAddress`, `iban`, `licenseNumber` |
| Ne sort jamais de l'API | `passwordHash` |

---

## Cas 6 : la facture de mars

| Rubrique | Contenu |
|---|---|
| Problème | L'API n'a aucune limite d'appels. La boucle d'un partenaire l'appelle une fois par seconde et par visiteur du site partenaire. |
| Dégât (prix) | Chaque appel coûte 0,002 €. Un seul visiteur qui laisse la page ouverte une journée fait 86 400 appels, soit environ 173 €. Avec des milliers de visiteurs, la facture est multipliée par 40. |
| Principe | Rate limiting, quota, réponse 429, en-tête `Retry-After` (RFC 6585, OWASP API4:2023). |
| Règle 6 | Un compteur à l'entrée. |
| Mise en place | On compte les appels par clé API (un compteur par client), par exemple 60 requêtes par minute et un quota journalier. Au-delà, l'API renvoie `429 Too Many Requests` avec `Retry-After: 30`. |
| L'école sur une seule IP | Les 800 étudiants partagent un compteur : quelques-uns épuisent la limite et les autres sont bloqués à tort. Il faut compter par clé API ou par utilisateur, pas par IP. |
| La météo de Lyon | Elle change toutes les 10 à 15 minutes, pas toutes les secondes. On met la réponse en cache (`Cache-Control: max-age=600`), et 10 000 appels identiques coûtent un seul appel au fournisseur. Le cache n'est pas traité dans le cours : c'est un complément. |

---

## Cas 7 : la mise à jour du 3 mars

| Rubrique | Contenu |
|---|---|
| Dégât (prix) | L'appli est installée sur 200 000 téléphones, et le support a reçu 4 000 appels le lendemain de la mise à jour. Des soldes vides et des virements bloqués, pour une banque, c'est grave pour sa réputation. |
| Principe | Versioning, changements non cassants vs cassants, dépréciation (SemVer, RFC 8594). |
| Règle 7 | On ajoute, on ne casse pas ; sinon, nouvelle version. |

**Classement des changements**

| Ligne | Changement | Verdict | Raison | Version |
|---|---|---|---|---|
| 1 | Ajout de `currency` | Non cassant | L'ancienne appli ignore ce champ. | v1 |
| 2 | Renommage de `balance` | Cassant | L'appli lit un champ qui n'existe plus. | v2 |
| 3 | Suppression de `iban` | Cassant | Même raison. | v2 |
| 4 | Raison obligatoire | Cassant | Les virements de l'ancienne appli sont refusés. | v2 |
| 5 | Nouvelle route `/cards` | Non cassant | Personne ne l'appelait. | v1 |

**Plan**

| Étape | Action |
|---|---|
| Tout de suite | Les lignes 1 et 5 partent en v1. |
| Nouvelle version | Les lignes 2, 3 et 4 vont dans une v2. |
| Transition | La v1 reste en ligne, marquée dépréciée (en-têtes `Deprecation` et `Sunset`, avec une date de fin annoncée), le temps que les utilisateurs mettent l'appli à jour. |
| Ligne 2 sans rien casser | On ajoute `availableBalance` à côté de `balance`, gardé et marqué déprécié. Les nouvelles applis lisent le nouveau champ, les anciennes continuent de fonctionner. |

---

## Cas 8 : la conversation

| Rubrique | Contenu |
|---|---|
| Problème | Front et back n'ont rien écrit en commun. Chacun a supposé le format des champs, et le back a changé les noms sans prévenir le front. |
| Dégât (prix) | L'appli affiche « 2490 € » au lieu de 24,90 € et « Invalid Date ». Ça fait perdre des clients, et chaque bug repris coûte du temps de dev. |
| Principe | Contrat d'API, OpenAPI 3.1, design-first, génération de documentation, de faux serveurs et de tests. |
| Règle 8 | Le contrat d'abord, le code ensuite. |
| Document à produire | Une spécification OpenAPI de la route : chemin et méthode, chaque champ avec son type, son unité et son format (par exemple `price` en centimes entiers, date en ISO 8601), et les codes d'erreur. Le front développe ensuite contre un faux serveur généré à partir de ce contrat. |

**Malentendus**

| Qui | Ce qui s'est passé | Résultat |
|---|---|---|
| Sarah | Attend `{price, date}`, sans unité ni format précisés. | Aucune base commune. |
| Tom | Envoie `amount_cents: 2490`, soit des centimes. | Sarah affiche « 2490 € ». |
| Tom | Envoie `created: 1795000000`, un timestamp Unix. | Sarah affiche « Invalid Date ». |
| Tom | Renomme les champs le lundi, mais ne prévient que Karim. | Sarah n'est pas au courant. |

---

## Cas 9 : le test qui dit toujours oui

| Rubrique | Contenu |
|---|---|
| Problème | Le test ne vérifie que le statut 200, pas le montant total. Il passe donc même si le calcul est faux. |
| Dégât (prix) | Sur un panier de 50 €, le total attendu est de 45 € et le client paie 40,50 € en production. Le test est resté vert pendant deux mois : 4,50 € perdus par commande pendant deux mois. |
| Principe | Tests d'API (cas normal, cas d'erreur), exécution à chaque push dans la CI, pyramide des tests. |
| Règle 9 | Ce qui n'est pas testé est déjà cassé. |

**Tests**

| Cas | Entrée | Attendu |
|---|---|---|
| Test réécrit | Panier connu à 50 € | `expect(res.status).toBe(200)` et `expect(res.body.total).toBe(45.00)` |
| Code promo invalide ou expiré | Panier à 50 € + code invalide | 400, et le total reste à 50 €. |
| Même code envoyé deux fois | Panier + code valide ×2 | La remise ne s'applique qu'une seule fois. |

---

## Cas 10 : sept lignes, combien de problèmes ?

**Problèmes classés par gravité**

| Rang | Problème | Catégorie | Conséquence |
|---|---|---|---|
| 1 | Aucune authentification ni vérification que le demandeur est bien l'utilisateur concerné. | Sécurité | N'importe qui lit les commandes de n'importe qui (faille IDOR) : fuite de données massive. |
| 2 | L'objet `user` est renvoyé entier, avec le hash du mot de passe. | Sécurité | Hash et données personnelles exposés. |
| 3 | Aucun test du cas `null`. | Stabilité | Plantage si l'utilisateur n'existe pas : l'API devient instable. |
| 4 | `id` n'est pas validé. | Stabilité | Entrées invalides transmises à la base. |
| 5 | Commandes renvoyées sans pagination, alors qu'un client fidèle peut en avoir 3 000. | Performance | Réponses lourdes et lentes. |
| 6 | L'URL contient un verbe, avec l'id en query string. | Style | Cosmétique, mais trompe les utilisateurs de l'API. |
| 7 | Ni version ni gestion d'erreur. | Style / stabilité | Aucune évolution possible sans casser, erreurs non maîtrisées. |

**Ordre de priorité** : sécurité > stabilité > performance > style.

| Rubrique | Contenu |
|---|---|
| Si l'id n'existe pas | `findById` renvoie `null`, puis `user.id` lève une `TypeError`. L'erreur n'est pas attrapée : on obtient un 500 brut ou une requête qui reste bloquée, au lieu d'un 404. |
| Route réécrite | Applique les règles 1 (`GET /v1/users/:id/orders`), 2 (400, 403, 404 explicites), 3 (pagination avec `limit` plafonné) et 5 (seulement `id` et `name` renvoyés pour l'utilisateur). |
