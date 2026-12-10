#!/usr/bin/env bash
# Étape 0 : le contrat d'abord, une base reproductible.
# Prérequis : base démarrée (bun run db:up), migrée et seedée.
#   bash preuves/etape-0/capturer.sh > preuves/etape-0/captures.txt
set -euo pipefail
cd "$(dirname "$0")/../.."
PSQL="docker exec miamzy-db-1 psql -U miamzy -d miamzy -At"
# Les lignes « Loaded Prisma config » et le préfixe du workspace n'apportent rien à la preuve.
quiet() { sed -e 's/^@miamzy\/api [a-z:]*: //' -e '/^Loaded Prisma config/d' -e '/^$/d'; }

echo "# Étape 0 : contrat d'abord, base reproductible"

echo; echo "### A. Le contrat est commité avant le code de l'API"
# Pas de date : la réécriture des messages de commit (étapes 1 à 8) a remplacé les heures d'origine.
# sed plutôt que head : head ferme le tube et pipefail ferait échouer le script.
echo '$ git log --reverse --format="%h %s" -- contracts/openapi.yaml apps/api/src'
git log --reverse --format='%h %s' -- contracts/openapi.yaml apps/api/src | sed -n '1,3p'

echo; echo "### B. Version du contrat (1.0.0 à l'étape 0, 1.1.0 depuis l'étape 7)"
echo "étape 0 : $(grep -m1 '^  version:' preuves/etape-7/openapi-1.0.0.yaml | awk '{print $2}')"
echo "actuel  : $(grep -m1 '^  version:' contracts/openapi.yaml | awk '{print $2}')"

echo; echo "### C. Toutes les migrations sont appliquées"
bun run db:status 2>&1 | quiet

echo; echo "### D. Aucune dérive entre le schéma Prisma et la base"
echo '$ bun run --filter @miamzy/api db:drift'
bun run --filter @miamzy/api db:drift 2>&1 | quiet

echo; echo "### E. Volume de la base (le seed crée 5 000 commandes, les scripts de preuve en ajoutent)"
for t in restaurants dishes users orders order_items payments; do
  printf '%-12s %s\n' "$t" "$($PSQL -c "SELECT count(*) FROM $t")"
done
