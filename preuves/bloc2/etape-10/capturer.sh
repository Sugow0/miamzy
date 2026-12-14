#!/usr/bin/env bash
# Bloc 2, étape 10 : un jeton partenaire en lecture seule.
#   API=http://localhost:3102 bash preuves/bloc2/etape-10/capturer.sh > preuves/bloc2/etape-10/captures.txt
# Prérequis : migration `partners` appliquée (bun run db:migrate), API lancée avec
# RATE_LIMIT_CAPACITY=100000. Les jetons ne sont jamais affichés (<jeton>).
# Laisse deux lignes dans la table partners (une révoquée) : voir DECISIONS.md D39.
set -euo pipefail
cd "$(dirname "$0")/../.."; source ./lib.sh; source ./bloc2/lib.sh
ROOT=$(cd .. && pwd)
PSQL="docker exec miamzy-db-1 psql -U miamzy -d miamzy -At"
hide() { sed -E 's/Bearer [A-Za-z0-9._-]+/Bearer <jeton>/'; }
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT

# show_cmd : la commande tapée (`bun run partner:…`), pas les deux lignes que Bun
# affiche en déléguant au workspace (`cd apps/api && …`, puis la commande interne).
show_cmd() { sed -E '/^\$ bun --env-file/d; s/^\$ cd apps\/api \&\& /$ /'; }

# issue <nom> <restaurant> : émet un jeton par le script d'administration. Le jeton
# (sortie standard) va dans un fichier temporaire ; les messages (sortie d'erreur,
# sans secret) sont affichés.
issue() {
  (cd "$ROOT" && bun run partner:issue "$1" "$2") > "$TMP/token" 2> "$TMP/msg"
  show_cmd < "$TMP/msg"
  cat "$TMP/token"
}
# payload <jeton> : la partie du milieu, décodée (base64url complété à la bonne longueur).
# found <fichier de valeurs> <fichier de texte> : combien de ces valeurs apparaissent dans le texte.
# Une recherche par valeur : `grep -oFf` de macOS en manque sur une ligne très longue.
found() {
  local n=0 v
  while read -r v; do grep -qF "$v" "$2" && n=$((n + 1)); done < "$1"
  echo "$n"
}
payload() {
  local p; p=$(cut -d. -f2 <<<"$1" | tr '_-' '/+')
  while [ $(( ${#p} % 4 )) -ne 0 ]; do p="$p="; done
  base64 -d <<<"$p"
}

REST=$($PSQL -c "SELECT id FROM restaurants ORDER BY id LIMIT 1")
OTHER=$($PSQL -c "SELECT id FROM restaurants ORDER BY id OFFSET 1 LIMIT 1")

echo "# Bloc 2, étape 10 : jeton partenaire en lecture seule"
echo "restaurant du partenaire : $REST ($($PSQL -c "SELECT name FROM restaurants WHERE id = '$REST'"))"
echo "autre restaurant         : $OTHER ($($PSQL -c "SELECT name FROM restaurants WHERE id = '$OTHER'"))"

echo; echo "### A. Émettre un jeton limité à la lecture des commandes d'un restaurant"
issue "Stats Resto (preuve)" "$REST" > "$TMP/out"
sed '$d' "$TMP/out"; TP=$(tail -n 1 "$TMP/out")
echo "jeton : <jeton> ($(cut -d. -f1-3 <<<"$TP" | tr '.' '\n' | wc -l | tr -d ' ') parties, jamais affiché) ; contenu décodé :"
payload "$TP" | jq '{sub, role, scope, restaurantId, "exp - iat (jours)": ((.exp - .iat) / 86400)}'
PID=$(payload "$TP" | jq -r .sub)
echo "ligne en base : $($PSQL -c "SELECT id || ' | ' || name || ' | restaurant ' || restaurant_id || ' | revoked_at ' || coalesce(revoked_at::text, 'NULL') FROM partners WHERE id = '$PID'")"
# Un second partenaire du même restaurant, pour montrer en F que le retrait ne le touche pas.
issue "Compta Resto (preuve)" "$REST" > "$TMP/out2"; TP2=$(tail -n 1 "$TMP/out2")

echo; echo "### B. Avec ce jeton, lire les commandes de ce restaurant : 200"
echo "\$ curl -si '$API/v1/restaurants/$REST/orders?limit=100' -H 'Authorization: Bearer <jeton>'"
curl -si "$API/v1/restaurants/$REST/orders?limit=100" -H "Authorization: Bearer $TP" | tr -d '\r' | sed -n '1p'
curl -s "$API/v1/restaurants/$REST/orders?limit=100" -H "Authorization: Bearer $TP" \
  | jq -r '"\(.data | length) commandes sur la première page, page suivante : \(.nextCursor != null)", "une commande telle que le partenaire la voit :"'
curl -s "$API/v1/restaurants/$REST/orders?limit=1" -H "Authorization: Bearer $TP" | jq '.data[0]'
# Toutes les pages, gardées telles quelles pour le détecteur.
CURSOR=""; PAGES=0; : > "$TMP/pages"
while :; do
  PAGE=$(curl -s "$API/v1/restaurants/$REST/orders?limit=100${CURSOR:+&cursor=$CURSOR}" -H "Authorization: Bearer $TP")
  echo "$PAGE" >> "$TMP/pages"; PAGES=$((PAGES + 1))
  CURSOR=$(jq -r '.nextCursor // empty' <<<"$PAGE"); [ -n "$CURSOR" ] || break
done
jq -r '.data[].id' "$TMP/pages" > "$TMP/ids"
IDS="{$(paste -sd, "$TMP/ids")}"
echo "parcours complet : $PAGES pages, $(wc -l < "$TMP/ids" | tr -d ' ') commandes ($(sort -u "$TMP/ids" | wc -l | tr -d ' ') ids distincts)"
echo "en base : $($PSQL -c "SELECT count(*) FROM orders WHERE restaurant_id = '$REST'") commandes pour ce restaurant, $($PSQL -c "SELECT count(*) FROM orders") au total"
echo "commandes renvoyées qui sont d'un autre restaurant (vérifié en base) : $($PSQL -c "SELECT count(*) FROM orders WHERE id = ANY('$IDS'::uuid[]) AND restaurant_id <> '$REST'")"
echo "clés des commandes renvoyées : $(jq -c '[.data[] | keys] | add | unique' "$TMP/pages" | jq -sc 'add | unique')"
# Détecteur : les identifiants des clients et des livreurs de CES commandes, lus en base,
# cherchés dans tout le texte des réponses. Témoin : les ids des commandes, eux, y sont.
$PSQL -c "SELECT DISTINCT user_id FROM orders WHERE restaurant_id = '$REST'
          UNION SELECT DISTINCT courier_id FROM orders WHERE restaurant_id = '$REST' AND courier_id IS NOT NULL" > "$TMP/people"
$PSQL -c "SELECT id FROM orders WHERE restaurant_id = '$REST'" > "$TMP/orders"
echo "détecteur : $(wc -l < "$TMP/people" | tr -d ' ') identifiants de clients et de livreurs de ces commandes (lus en base), trouvés dans les réponses : $(found "$TMP/people" "$TMP/pages")"
echo "témoin    : $(wc -l < "$TMP/orders" | tr -d ' ') identifiants de commandes de ce restaurant (lus en base), trouvés dans les réponses : $(found "$TMP/orders" "$TMP/pages")"

DISH=$($PSQL -c "SELECT id FROM dishes WHERE restaurant_id = '$REST' ORDER BY id LIMIT 1")
ORDERS_BEFORE=$($PSQL -c "SELECT count(*) FROM orders")
show "C. Avec ce jeton, créer une commande : 403" -X POST "$API/v1/orders" -H "$J" -H "Authorization: Bearer $TP" \
  -d "{\"restaurantId\":\"$REST\",\"items\":[{\"dishId\":\"$DISH\",\"quantity\":1}]}" | hide
echo "commandes en base : $ORDERS_BEFORE avant, $($PSQL -c "SELECT count(*) FROM orders") après"

PENDING=$($PSQL -c "SELECT id FROM orders WHERE restaurant_id = '$REST' AND status = 'pending' ORDER BY id DESC LIMIT 1")
[ -n "$PENDING" ] || { echo "aucune commande en attente dans ce restaurant : relancer bun run db:seed" >&2; exit 1; }
PAYMENTS_BEFORE=$($PSQL -c "SELECT count(*) FROM payments")
show "D. Avec ce jeton, payer une commande de ce restaurant : 403" -X POST "$API/v1/orders/$PENDING/payments" -H "$J" \
  -H "Authorization: Bearer $TP" -H "Idempotency-Key: preuve-e10-$(date +%s)-$RANDOM" -d '{"method":"card"}' | hide
echo "paiements en base : $PAYMENTS_BEFORE avant, $($PSQL -c "SELECT count(*) FROM payments") après ; commande $PENDING : $($PSQL -c "SELECT status FROM orders WHERE id = '$PENDING'")"

show "E. Avec ce jeton, lire les commandes d'un autre restaurant : 404" "$API/v1/restaurants/$OTHER/orders" -H "Authorization: Bearer $TP" | hide
A=$(curl -s "$API/v1/restaurants/$OTHER/orders" -H "Authorization: Bearer $TP")
B=$(curl -s "$API/v1/restaurants/01900000-0000-7000-8000-000000000000/orders" -H "Authorization: Bearer $TP")
echo "même corps que pour un restaurant qui n'existe pas : $([ "$A" = "$B" ] && echo oui || echo NON)"
echo "commandes de l'autre restaurant en base : $($PSQL -c "SELECT count(*) FROM orders WHERE restaurant_id = '$OTHER'") (aucune renvoyée)"

echo; echo "### F. Bonus : retirer l'accès à ce partenaire, puis le même appel qu'en B : 401"
(cd "$ROOT" && bun run partner:revoke "$PID" 2>&1) | show_cmd
show "F1. même appel qu'en B, partenaire révoqué : 401" "$API/v1/restaurants/$REST/orders?limit=1" -H "Authorization: Bearer $TP" | hide
echo "F2. l'autre partenaire du même restaurant, même clé de signature : $(curl -s -o /dev/null -w '%{http_code}' "$API/v1/restaurants/$REST/orders?limit=1" -H "Authorization: Bearer $TP2")"
echo "lignes partners de cette preuve : $($PSQL -c "SELECT string_agg(name || ' revoked_at ' || coalesce(to_char(revoked_at, 'YYYY-MM-DD HH24:MI:SS'), 'NULL'), ' ; ' ORDER BY name) FROM partners WHERE id IN ('$PID', '$(payload "$TP2" | jq -r .sub)')")"
