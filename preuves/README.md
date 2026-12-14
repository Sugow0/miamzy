# Preuves

Une preuve par étape : `capturer.sh` produit `captures.txt` contre l'API qui tourne, et `bloc2/images.sh` (ou `images.sh`) en tire les images. On ne modifie jamais une sortie à la main : on rejoue le script.

| Dossier | Contrat | Comment la rejouer |
|---|---|---|
| `etape-0` à `etape-8` | 1.x (TP 1) | **Figées.** Elles prouvent l'état du TP 1 : sans jeton et avec `userId` dans le corps. Depuis le bloc 2 (contrat 2.0.0, jeton obligatoire, `userId` retiré), elles reçoivent 401 ou 422. Pour les rejouer : `git switch --detach e071e8f` (dernier commit du TP 1), `bun run db:migrate && bun run db:seed`, lancer l'API, puis le script. |
| `bloc2/etape-*` | 2.x (bloc 2) | Contre l'API actuelle, port 3100 : `API=http://localhost:3100 bash preuves/bloc2/etape-<n>/capturer.sh > preuves/bloc2/etape-<n>/captures.txt`. Les en-têtes de chaque script donnent les variables nécessaires. |
