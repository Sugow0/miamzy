#!/usr/bin/env bash
# Bloc 2, étape 8 : une recherche sans injection.
# Contre l'API qui tourne sur la base de développement seedée (lecture seule) :
#   PORT=3101 RATE_LIMIT_CAPACITY=100000 bun --env-file=.env apps/api/src/index.ts &
#   API=http://localhost:3101 bash preuves/bloc2/etape-8/capturer.sh > preuves/bloc2/etape-8/captures.txt
set -euo pipefail
cd "$(dirname "$0")/../.."; source ./lib.sh; source ./bloc2/lib.sh
ROOT="$(cd .. && pwd)"
ROUTE="apps/api/src/routes/restaurants.ts"
PSQL="docker exec miamzy-db-1 psql -U miamzy -d miamzy -At"
T=$(token_for client1@miamzy.test)
hide() { sed -E 's/Bearer [A-Za-z0-9._-]+/Bearer <jeton>/'; }
# search <q> : la réponse de GET /v1/restaurants?q=<q>, q encodé par curl.
search() { curl -s -G "$API/v1/restaurants" --data-urlencode "q=$1" -H "Authorization: Bearer $T"; }

echo "# Bloc 2, étape 8 : recherche de restaurants sans injection"
echo "restaurants en base (témoin, lu par psql) : $($PSQL -c "SELECT count(*) FROM restaurants")"
echo "appelant : client1@miamzy.test (jeton masqué)"

show "A. ?q=piz : les pizzerias" -G "$API/v1/restaurants" --data-urlencode "q=piz" \
  -H "Authorization: Bearer $T" | hide

show "B. ?q=' OR '1'='1 : 0 résultat, pas toute la table" -G "$API/v1/restaurants" \
  --data-urlencode "q=' OR '1'='1" -H "Authorization: Bearer $T" | hide
echo "URL réellement envoyée : $(curl -s -o /dev/null -w '%{url_effective}' -G "$API/v1/restaurants" --data-urlencode "q=' OR '1'='1" -H "Authorization: Bearer $T")"

echo; echo "### C. Les jokers de LIKE sont des caractères ordinaires"
for q in "%%" "__" "' OR '1'='1' --" "x'; DROP TABLE restaurants; --" "PIZ"; do
  # Une seule requête par valeur : le nombre et les noms viennent de la même réponse.
  r=$(search "$q")
  printf '%-34s -> %s résultat(s) %s\n' "q=$q" "$(jq '.data | length' <<<"$r")" "$(jq -c '[.data[].name]' <<<"$r")"
done
printf '%-34s -> %s\n' "q=% (trop court)" "$(curl -s -o /dev/null -w '%{http_code}' -G "$API/v1/restaurants" --data-urlencode "q=%" -H "Authorization: Bearer $T") ($(search "%" | jq -r .error.code))"
echo "restaurants en base après ces recherches : $($PSQL -c "SELECT count(*) FROM restaurants")"

echo; echo "### D. Ce que PostgreSQL a reçu pour la dernière recherche arrivée à la base (pg_stat_activity)"
# La valeur cherchée n'apparaît pas dans le texte de la requête : seulement $1.
$PSQL -c "SELECT regexp_replace(query, '\s+', ' ', 'g') FROM pg_stat_activity
  WHERE query LIKE '%FROM restaurants%ILIKE%' AND pid <> pg_backend_pid() ORDER BY query_start DESC LIMIT 1"

echo; echo "### E. La ligne de code qui construit la requête ($ROUTE)"
grep -n -B2 -A2 'ILIKE \${' "$ROOT/$ROUTE"
echo "échappement de % _ et \\ :"
grep -n 'replace(' "$ROOT/$ROUTE"
echo "appels à .unsafe( dans apps/api/src : $(grep -rn 'unsafe(' "$ROOT/apps/api/src" | wc -l | tr -d ' ')"

echo; echo "### F. Le garde-fou : aucune requête construite en collant du texte"
(cd "$ROOT/apps/api" && bun --env-file=../../.env test test/no-raw-sql.test.ts 2>&1) \
  | grep -E '^\(pass\)|^\(fail\)| pass$| fail$|^Ran' | sed -E 's/ \[[0-9.]+m?s\]$//'
