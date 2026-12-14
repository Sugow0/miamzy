# Compte rendu – Études de cas

# ÉTUDES DE CAS – BLOC 2

## TP : Attaquer, puis sécuriser

**Matière :** Web Services – M2 Full Stack

---

# CAS 1 – Le bulletin de Léa

### 1. Le problème

Le problème est une faille d'autorisation au niveau de la ressource, appelée **IDOR** (Insecure Direct Object Reference) ou **BOLA** (Broken Object Level Authorization).

Le middleware `verifierJeton` vérifie que l'élève est connecté. En revanche, la route ne vérifie pas que le bulletin demandé lui appartient. Elle récupère simplement le bulletin correspondant à l'identifiant placé dans l'URL.

### 2. Ce que l'attaquant peut faire concrètement

Léa consulte normalement `/v1/bulletins/2087`. Si elle remplace `2087` par `2088`, le serveur renvoie le bulletin 2088 dès lors qu'il existe, même s'il appartient à un autre élève.

Un attaquant peut répéter cette opération avec plusieurs identifiants. Il pourrait ainsi consulter des notes, des appréciations et d'autres informations personnelles. Le sujet ne donne pas le nombre de bulletins ni les performances du serveur : on ne peut donc pas annoncer un temps précis pour récupérer toute l'école. En revanche, l'énumération peut être automatisée et ne demande pas de contourner la connexion.

### 3. La règle du cours

Il faut contrôler les droits **pour chaque ressource**, et pas seulement vérifier que l'utilisateur est connecté. L'identité de l'élève doit venir du jeton vérifié, jamais d'une valeur que l'utilisateur peut choisir librement.

### 4. Notre correction

On peut intégrer l'identifiant de l'élève connecté directement dans la recherche. Ainsi, la base ne renvoie que le bulletin demandé s'il appartient bien à cet élève.

```javascript
app.get('/v1/bulletins/:id', verifierJeton, async (req, res) => {
  const bulletin = await db.bulletins.findOne({
    id: req.params.id,
    eleveId: req.user.id
  });

  if (!bulletin) {
    return res.status(404).json({ error: "Bulletin introuvable" });
  }

  return res.json(bulletin);
});
```

Nous choisissons `404 Not Found` pour ne pas indiquer si le bulletin existe chez un autre élève. Un `403 Forbidden` serait aussi possible dans une conception qui assume de révéler l'existence de la ressource, mais le `404` évite ici cette information supplémentaire.

# CAS 2 – Deux réponses, une nuit agitée

### 1. Le problème

Les 40 000 appels en trois heures montrent une tentative massive sur la route de connexion. Il s'agit au minimum d'une **attaque par force brute**. Si les mots de passe testés proviennent de fuites d'autres services, on parle plus précisément de *credential stuffing*.

Il y a un deuxième problème : le serveur ne répond pas de la même façon selon que l'adresse e-mail existe ou non. Il permet donc l'énumération des comptes.

### 2. Ce que l'attaquant peut faire concrètement

Avec un `401` accompagné du message « Mot de passe incorrect pour ce compte », l'attaquant sait que l'adresse existe. Avec un `404` et le message « Aucun compte avec cet e-mail », il sait que l'adresse n'est pas enregistrée.

Il peut commencer par constituer une liste de comptes valides, puis concentrer ses essais de mots de passe sur ces comptes. Les 40 000 requêtes indiquent que la route n'est pas suffisamment protégée contre les tentatives répétées.

### 3. La règle du cours

Il faut limiter les tentatives de connexion et éviter de donner des informations sur l'existence d'un compte dans les réponses. Les protections doivent être appliquées côté serveur.

### 4. Notre correction

Nous mettrions en place trois mesures complémentaires :

1. Un **rate limiting**, avec des limites par adresse IP et par compte, pour ralentir les essais automatisés.
2. Un délai progressif ou un blocage temporaire après plusieurs échecs. Une authentification multifacteur peut ajouter une protection en cas de mot de passe découvert.
3. Un message identique lorsque l'adresse n'existe pas ou lorsque le mot de passe est faux.

Exemple simplifié pour le message de connexion :

```javascript
app.post('/v1/login', limiterConnexion, async (req, res) => {
  const user = await db.users.findByEmail(req.body.email);

  const motDePasseValide = user
    ? await bcrypt.compare(req.body.password, user.passwordHash)
    : false;

  if (!motDePasseValide) {
    return res.status(401).json({
      error: "Identifiants incorrects"
    });
  }

  return res.json({ message: "Connexion réussie" });
});
```

La réponse à un échec d'authentification est donc **HTTP 401 Unauthorized**, avec le même message dans les deux cas. Si la limite de tentatives est atteinte, le serveur peut répondre **HTTP 429 Too Many Requests**. Ces deux réponses ne se contredisent pas : `401` concerne les identifiants, tandis que `429` signale un trop grand nombre de requêtes.

# CAS 3 – Qui es-tu ? Je te crois sur parole

### 1. Le problème

La fonction récupère la deuxième partie du JWT et la décode avec `atob`, puis lit les champs `sub` et `role`. Elle ne vérifie pas la signature. Elle ne sait donc pas si le contenu vient réellement du serveur qui a émis le jeton.

Décoder un JWT et vérifier un JWT sont deux opérations différentes. Ici, seule la première est faite.

### 2. Ce que l'attaquant peut faire concrètement

Un membre peut récupérer son propre jeton, décoder son contenu, remplacer la valeur `"role": "membre"` par `"role": "coach"`, puis reconstruire un jeton avec ce nouveau contenu. Comme le serveur ne vérifie pas la signature, il risque d'accepter le rôle modifié.

Le sujet précise aussi que les jetons ne sont jamais renouvelés et ne montre pas de date d'expiration. Si un jeton est volé, il peut donc rester utilisable longtemps, potentiellement jusqu'à ce qu'une mesure côté serveur le rende inutilisable.

### 3. La règle du cours

Avant d'utiliser les informations d'un JWT, le serveur doit vérifier sa signature avec une bibliothèque adaptée. Il doit aussi contrôler les claims nécessaires, notamment l'expiration (`exp`), et selon l'application l'émetteur (`iss`) et le destinataire (`aud`). L'algorithme accepté doit être défini côté serveur.

### 4. Notre correction

La fonction doit d'abord vérifier la présence du header `Authorization`, puis vérifier le jeton. Ce n'est qu'après cette vérification qu'elle peut utiliser l'identifiant et le rôle.

```javascript
function utilisateurCourant(req, res, next) {
  const auth = req.headers.authorization;

  if (!auth || !auth.startsWith("Bearer ")) {
    return res.status(401).json({ error: "Authentification requise" });
  }

  const token = auth.slice(7);

  try {
    const contenu = jwt.verify(token, process.env.JWT_SECRET, {
      algorithms: ["HS256"],
      issuer: "salle-sport",
      audience: "application-sport"
    });

    req.user = {
      id: contenu.sub,
      role: contenu.role
    };

    return next();
  } catch (error) {
    return res.status(401).json({ error: "Jeton invalide ou expiré" });
  }
}
```

Au moment de l'émission, le jeton doit avoir une durée de vie limitée, par exemple 15 minutes avec un claim `exp`. Si l'application prévoit des sessions longues, elle peut utiliser un mécanisme de renouvellement sécurisé avec des *refresh tokens* protégés et renouvelés. En cas de vol, il faut pouvoir révoquer la session ou le jeton concerné.

# CAS 4 – Le partenaire nutrition

### 1. Le problème

La clé API est partagée et donne accès aux données de santé de tous les adhérents. Or, seuls 300 adhérents utilisent NutriApp sur les 12 000 inscrits. Le partenaire a donc beaucoup plus de droits que nécessaire.

Les deux requêtes du sujet montrent qu'il suffit de changer l'identifiant dans l'URL pour consulter les données d'un autre membre. Aucune autorisation individuelle n'est visible dans l'échange HTTP.

### 2. Ce que l'attaquant peut faire concrètement

Avec cette clé, NutriApp peut potentiellement accéder aux données des **12 000 adhérents**, alors qu'elle ne devrait accéder qu'aux données des **300 personnes qui ont choisi de l'utiliser**.

Le sujet ne montre pas qu'un adhérent a donné son accord pour que ses données soient transmises. Le simple fait que la salle signe un partenariat ne vaut pas autorisation individuelle de chaque membre. Le poids, la fréquence cardiaque et les blessures sont des données de santé, donc des données particulièrement protégées par le RGPD. Il faut une base juridique pour le traitement et une condition valable au titre de l'article 9 du RGPD ; dans ce type de scénario, le consentement explicite peut être une solution, s'il est libre, spécifique, éclairé et révocable.

Si NutriApp se fait pirater et que la clé fuit, l'accès ne se limite pas aux 300 utilisateurs : la clé globale expose potentiellement les données des 12 000 membres. Il faut considérer la clé comme compromise.

### 3. La règle du cours

On doit appliquer le **moindre privilège** : chaque partenaire ne reçoit que les droits nécessaires, sur les seules données des personnes qui ont autorisé l'accès, et pour une durée limitée. Il faut aussi respecter la minimisation des données et la limitation des finalités prévues par le RGPD.

### 4. Notre correction

Nous remplacerions la clé globale par une autorisation individuelle, par exemple avec OAuth 2.0 :

1. L'adhérent se connecte à son compte de la salle.
2. Il choisit de connecter NutriApp.
3. Un écran explique quelles données seront partagées et dans quel but.
4. L'adhérent accepte ou refuse. Il doit pouvoir retirer son autorisation.
5. NutriApp reçoit un jeton lié à cet adhérent, avec un périmètre précis, par exemple `health:read`, une audience limitée à NutriApp et une durée de validité.
6. L'API vérifie à chaque requête que le jeton autorise l'accès aux données de cet adhérent uniquement.

En cas de fuite, il faut d'abord révoquer la clé ou les jetons concernés, les remplacer, puis examiner les journaux pour déterminer quelles données ont été consultées. Il faut ensuite évaluer la violation au regard du RGPD : si elle présente un risque pour les personnes, l'autorité de contrôle doit être notifiée dans les 72 heures après en avoir pris connaissance ; si le risque est élevé, les personnes concernées doivent également être informées.

# CAS 5 – Le bouton invisible

### 1. Le problème

Il s'agit d'une **Broken Function Level Authorization (BFLA)**. Le bouton d'export est caché dans le frontend pour les vendeurs, mais la route API ne vérifie pas que la personne qui l'appelle est administratrice.

Masquer un bouton améliore éventuellement l'interface, mais ce n'est pas un contrôle de sécurité : le code du frontend est envoyé au navigateur et la route reste accessible.

### 2. Ce que l'attaquant peut faire concrètement

Oui, un vendeur connecté peut essayer d'obtenir l'export. Il peut repérer l'adresse de la route dans le code JavaScript livré au navigateur, dans les outils réseau du navigateur ou dans les échanges effectués par l'application. Il peut ensuite appeler cette adresse avec son propre jeton depuis Postman, Bruno ou `curl`.

Si le serveur ne vérifie que le jeton, il risque de lui renvoyer tous les clients.

### 3. La règle du cours

La règle d'autorisation doit être appliquée côté serveur, sur chaque route sensible. L'authentification répond à la question « qui est connecté ? » ; l'autorisation répond à la question « cette personne a-t-elle le droit d'utiliser cette fonction ? ».

La différence avec le cas 1 est la suivante : le cas 1 concerne l'accès à un objet précis (un bulletin), alors que le cas 5 concerne l'accès à une fonctionnalité réservée à un rôle (l'export administrateur).

### 4. Notre correction

On ajoute un middleware qui contrôle le rôle après avoir vérifié le jeton :

```javascript
function verifierAdmin(req, res, next) {
  if (req.user.role !== "admin") {
    return res.status(403).json({ error: "Accès interdit" });
  }
  return next();
}

app.get(
  '/v1/admin/export-clients',
  verifierJeton,
  verifierAdmin,
  async (req, res) => {
    const clients = await db.clients.findAll();
    return res.json(clients);
  }
);
```

Un vendeur correctement authentifié reçoit **HTTP 403 Forbidden**. Il est connecté, mais il n'a pas le droit d'utiliser cette fonction.

# CAS 6 – Le tarif qui n'existe pas

### 1. Le problème

La requête reçue contient trois valeurs qui auraient dû être refusées :

- `tarif: "agent"` : cette catégorie ne fait pas partie des choix proposés ;
- `prix: 0` : le client envoie lui-même le prix ;
- `valide: true` : le client essaie aussi de définir directement l'état du billet.

Le serveur fait une insertion avec `...req.body`. Il accepte donc des propriétés envoyées par le navigateur sans contrôler si elles sont autorisées.

### 2. Ce que l'attaquant peut faire concrètement

La liste déroulante n'empêche rien, car elle ne contrôle que l'interface. Un utilisateur peut modifier la requête HTTP avant de l'envoyer, par exemple avec les outils du navigateur ou un client API.

Il peut alors essayer de créer un billet avec un tarif non prévu, un prix nul et un statut déjà validé. Si le serveur enregistre ces valeurs, il ne maîtrise plus les règles tarifaires ni la validation du billet.

### 3. La règle du cours

Le serveur ne doit pas faire confiance aux données reçues du client. Il faut définir une liste de champs acceptés, vérifier les valeurs possibles et calculer côté serveur les informations qui ont un impact sur le paiement ou la validité.

### 4. Notre correction

Le client peut envoyer le trajet et le tarif demandé. Le serveur vérifie que ces valeurs sont valides, calcule le prix et fixe lui-même le statut initial du billet.

```javascript
app.post('/v1/billets', verifierJeton, async (req, res) => {
  const { trajet, tarif } = req.body;
  const tarifsAutorises = ["plein", "jeune", "senior"];

  if (!Number.isInteger(trajet) || !tarifsAutorises.includes(tarif)) {
    return res.status(400).json({ error: "Données invalides" });
  }

  const prix = await calculerPrix(trajet, tarif);

  const billet = await db.billets.insert({
    trajet,
    tarif,
    prix,
    userId: req.user.id,
    valide: false
  });

  return res.status(201).json(billet);
});
```

Le prix et le champ `valide` ne sont donc plus acceptés depuis le navigateur. Un tarif inconnu doit entraîner **HTTP 400 Bad Request**. En production, il faudrait également vérifier que le trajet existe et que l'utilisateur a le droit de le réserver.

# CAS 7 – La recherche

### 1. Le problème

La route est vulnérable à une **injection SQL** parce qu'elle ajoute directement le texte de recherche à la requête SQL. Le contenu saisi par l'utilisateur peut donc modifier la commande envoyée à la base.

### 2. Ce que l'attaquant peut faire concrètement

Si `q` vaut `harry`, la requête envoyée est :

```sql
SELECT * FROM livres WHERE titre LIKE '%harry%'
```

Avec `q` égal à `%' OR '1'='1`, la requête devient exactement :

```sql
SELECT * FROM livres WHERE titre LIKE '%%' OR '1'='1%'
```

La partie `LIKE '%%'` correspond à n'importe quelle chaîne non nulle. La requête renvoie donc tous les livres dont le titre n'est pas `NULL`, même si la deuxième condition n'est pas vraie.

La table `adherents` est-elle en danger ? Elle se trouve dans la même base, mais cela ne signifie pas que cette seule requête la renvoie automatiquement. En revanche, l'injection permet à un attaquant de tenter de modifier la requête ; si le moteur SQL, la structure de la base et les droits du compte utilisé le permettent, d'autres tables peuvent être ciblées. Le risque dépend donc aussi des permissions accordées au compte de connexion à la base.

### 3. La règle du cours

Il faut utiliser des requêtes préparées : la structure SQL est définie à l'avance et la valeur saisie est transmise séparément comme une donnée. Il faut également limiter les privilèges du compte utilisé par l'API.

### 4. Notre correction

Avec des paramètres SQL, la recherche devient :

```javascript
app.get('/v1/livres', async (req, res) => {
  const recherche = `%${req.query.q}%`;

  const livres = await db.query(
    "SELECT * FROM livres WHERE titre LIKE ?",
    [recherche]
  );

  return res.json(livres);
});
```

La valeur saisie est alors traitée comme du texte et ne peut plus modifier la structure de la requête. Un ORM n'est pas automatiquement sûr dans tous les cas : les méthodes paramétrées sont généralement adaptées, mais une requête SQL brute construite par concaténation reste vulnérable.

# CAS 8 – « C'est bon, je l'ai retirée »

### 1. Le problème

La clé API a été supprimée dans un commit récent, mais elle reste présente dans l'historique Git. Comme le dépôt est public, l'ancien commit peut toujours être consulté.

Il y a un deuxième problème indépendant : le mot de passe `admin123` est écrit directement dans le fichier et il est très faible.

### 2. Ce que l'attaquant peut faire concrètement

La commande indiquée dans le sujet suffit à retrouver l'ancienne version :

```bash
git show 7be0d13:config.js
```

L'attaquant peut ainsi récupérer la clé d'envoi d'e-mails et le mot de passe de la base. Il peut ensuite tenter d'utiliser ces accès pour envoyer des messages au nom de la startup ou se connecter à la base de données.

Supprimer une valeur dans le dernier commit ne révoque pas le secret et ne l'efface pas des anciens commits, des clones ou des copies déjà récupérées.

### 3. La règle du cours

Un secret qui a été publié doit être considéré comme compromis. Il ne faut pas stocker de clés API ni de mots de passe dans le dépôt Git, même si le dépôt est privé.

### 4. Notre correction

La première chose à faire n'est pas de réécrire l'historique Git : c'est de **révoquer ou remplacer immédiatement les secrets exposés**. Ensuite, l'équipe doit vérifier les journaux d'accès pour rechercher une éventuelle utilisation abusive.

Pour éviter que cela se reproduise, les valeurs doivent être placées dans des variables d'environnement ou dans un gestionnaire de secrets. Le fichier `.env` local doit être ajouté au `.gitignore` et ne doit pas être commité.

```javascript
module.exports = {
  MAIL_API_KEY: process.env.MAIL_API_KEY,
  DB_PASSWORD: process.env.DB_PASSWORD
};
```

On peut ensuite nettoyer l'historique Git pour retirer les anciennes valeurs, mais cela ne remplace jamais leur révocation : des copies du dépôt peuvent déjà exister.

# CAS 9 – Neuf lignes, combien de failles ?

### 1. Le problème

La route cumule plusieurs problèmes. En voici huit, en suivant le code fourni.

**1. Le JWT est seulement décodé, pas vérifié**

```javascript
const moi = jwt.decode(req.headers.authorization);
```

`decode()` lit le contenu du jeton, mais ne vérifie pas sa signature. Les informations qu'il contient ne sont donc pas fiables.

**2. Il n'y a pas de middleware d'authentification**

La route ne vérifie pas qu'un jeton valide a été présenté avant d'autoriser la modification. Même si la ligne `decode()` est présente, elle ne remplace pas une authentification vérifiée.

**3. L'identifiant de la cible vient du client (IDOR/BOLA)**

```sql
WHERE id = req.body.id
```

L'utilisateur choisit lui-même l'identifiant du compte à modifier. Il pourrait remplacer son propre identifiant par celui d'une autre personne.

**4. Les noms de colonnes sont injectés dans la requête SQL**

```javascript
nom + "='" + valeur + "'"
```

Les noms de champs sont intégrés directement dans la requête. Les paramètres SQL classiques ne permettent pas de remplacer un nom de colonne ; il faut donc sélectionner ces noms dans une liste blanche définie par le serveur.

**5. Les valeurs sont elles aussi concaténées dans la requête**

Une valeur contenant des caractères SQL peut sortir de son contexte de donnée et modifier la requête. Les valeurs doivent être transmises avec des paramètres, jamais ajoutées par concaténation.

**6. La route accepte tous les champs envoyés (mass assignment)**

```javascript
Object.entries(req.body.fields)
```

Aucun contrôle ne limite les champs modifiables. Un utilisateur pourrait notamment tenter de modifier son rôle ou d'autres propriétés internes.

**7. Le secret JWT est écrit dans les journaux**

```javascript
console.log('update par', moi, 'cle =', process.env.JWT_SECRET);
```

Toute personne ayant accès aux logs peut récupérer le secret. Si ce secret est utilisé pour signer les jetons, il pourrait servir à fabriquer de faux JWT. Il faut supprimer cette donnée des logs et renouveler le secret s'il a réellement été exposé.

**8. La réponse renvoie toutes les colonnes**

```sql
SELECT * FROM users WHERE id=...
```

`SELECT *` peut exposer des informations qui n'ont pas à être envoyées au navigateur, par exemple le hash du mot de passe ou des champs internes. La réponse doit se limiter aux données publiques nécessaires.

### 2. Ce que l'attaquant peut faire concrètement

En combinant ces défauts, un attaquant peut tenter de modifier le profil d'un autre utilisateur, d'injecter du SQL, de modifier des champs qui devraient être réservés au serveur ou de récupérer des informations internes. Si le secret JWT est accessible dans les journaux, le risque est encore plus important puisqu'il peut permettre de fabriquer des jetons acceptés par l'application.

### 3. La règle du cours

Les règles non respectées sont la vérification des JWT, le contrôle des autorisations, la validation des entrées, l'utilisation de requêtes paramétrées, la limitation des champs modifiables et la protection des secrets.

Les deux défauts supplémentaires du bloc 1 sont :
- **la validation des données** : la route ne vérifie pas la forme de `fields`, les noms de champs ni les formats des valeurs ;
- **la gestion des erreurs** : aucune erreur de base de données ou de validation n'est traitée explicitement. La route devrait renvoyer une réponse adaptée sans exposer de détails internes.

### 4. Notre correction

La route doit utiliser l'identité provenant du JWT vérifié, et non `req.body.id`. Les champs doivent être autorisés par le serveur, leurs valeurs validées, puis la mise à jour doit utiliser des paramètres SQL ou une méthode ORM sûre.

Voici le principe en pseudo-code JavaScript :

```javascript
app.post('/api/updateUser', verifierJeton, async (req, res) => {
  try {
    const userId = req.user.id; // identité issue du JWT vérifié
    const fields = req.body.fields;
    const champsAutorises = ["nom", "prenom", "email"];

    if (!fields || typeof fields !== "object" || Array.isArray(fields)) {
      return res.status(400).json({ error: "Données invalides" });
    }

    const noms = Object.keys(fields);
    if (noms.length === 0 || noms.some(n => !champsAutorises.includes(n))) {
      return res.status(400).json({ error: "Champs non autorisés" });
    }

    // Vérifier ici le type et le format de chaque valeur.
    // Utiliser une méthode ORM paramétrée ou des placeholders SQL.
    await db.users.update(fields, { where: { id: userId } });

    const utilisateur = await db.users.findPublicById(userId);
    return res.json(utilisateur);
  } catch (error) {
    // Journaliser un identifiant d'erreur, sans secret ni donnée sensible.
    console.error("Échec de la mise à jour du profil");
    return res.status(500).json({ error: "Erreur interne du serveur" });
  }
});
```

Dans cette correction, la liste blanche protège les noms de champs, tandis que l'ORM ou les paramètres protègent les valeurs. Il faut aussi vérifier les formats (par exemple celui de l'adresse e-mail) avant l'enregistrement.

À notre avis, le défaut le plus grave est l'absence de véritable authentification combinée à l'utilisation de `req.body.id` pour choisir le compte à modifier. Cela peut permettre à une personne non autorisée d'agir sur le profil d'un autre utilisateur. La fuite du secret JWT dans les logs est également critique si ce secret est réutilisable pour signer les jetons.

# CONCLUSION GÉNÉRALE

En travaillant sur ces neuf situations, on voit qu'une API ne devient pas sécurisée simplement parce qu'elle demande une connexion.

Chaque requête doit être contrôlée et chaque donnée reçue doit être considérée comme potentiellement dangereuse.

Les principales mesures à retenir sont :

1. Vérifier les autorisations pour chaque ressource.
2. Limiter les tentatives de connexion.
3. Vérifier systématiquement les signatures et les expirations des JWT.
4. Appliquer le principe du moindre privilège.
5. Vérifier les rôles directement côté serveur.
6. Valider les données et calculer les informations sensibles côté serveur.
7. Utiliser des requêtes SQL préparées.
8. Protéger les clés API et les mots de passe.
9. Ne jamais exposer de données sensibles dans les réponses ou les journaux.

**Pour conclure,** une API doit être prévue pour résister aux manipulations des utilisateurs, même lorsqu'ils sont déjà connectés. L'authentification permet de connaître l'utilisateur, l'autorisation détermine ce qu'il peut faire, et la validation garantit que les données traitées sont conformes aux règles de l'application.
