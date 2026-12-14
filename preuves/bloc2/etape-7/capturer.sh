#!/usr/bin/env bash
# Bloc 2, étape 7 : des champs et des valeurs vérifiés. Les quatre requêtes de l'énoncé.
#   API=http://localhost:3100 bash preuves/bloc2/etape-7/capturer.sh > preuves/bloc2/etape-7/captures.txt
set -euo pipefail
cd "$(dirname "$0")/../.."; source ./lib.sh; source ./bloc2/lib.sh
PSQL="docker exec miamzy-db-1 psql -U miamzy -d miamzy -At"
T1=$(token_for client1@miamzy.test); TC=$(token_for livreur@miamzy.test)
hide() { sed -E 's/Bearer [A-Za-z0-9._-]+/Bearer <jeton>/'; }
ME=$($PSQL -c "SELECT id FROM users WHERE email = 'client1@miamzy.test'")
read -r REST DISH PRICE < <($PSQL -F' ' -c "SELECT restaurant_id, id, price_cents FROM dishes ORDER BY id LIMIT 1")
ORDER=$($PSQL -c "SELECT o.id FROM orders o JOIN users c ON c.id = o.courier_id
  WHERE c.email = 'livreur@miamzy.test' ORDER BY o.id DESC LIMIT 1")
[ -n "$ME" ] && [ -n "$DISH" ] && [ -n "$ORDER" ] || { echo "données de démo absentes : bun run db:seed" >&2; exit 1; }
orders() { $PSQL -c "SELECT count(*) FROM orders"; }

echo "# Bloc 2, étape 7 : champs et valeurs vérifiés"

who() { $PSQL -c "SELECT role || ', prénom ' || first_name FROM users WHERE id = '$ME'"; }
WHO=$(who)
show "A. Modifier son profil en envoyant \"role\": \"admin\" : 422, le rôle ne change pas" -X PATCH "$API/v1/users/$ME" -H "$J" -H "Authorization: Bearer $T1" -d '{"firstName":"Pirate","role":"admin"}' | hide
echo "client1 en base : avant « $WHO », après « $(who) »"

BEFORE=$(orders)
show "B. Créer une commande avec une quantité négative : 422" -X POST "$API/v1/orders" -H "$J" -H "Authorization: Bearer $T1" -d "{\"restaurantId\":\"$REST\",\"items\":[{\"dishId\":\"$DISH\",\"quantity\":-3}]}" | hide
echo "commandes en base : $BEFORE avant, $(orders) après"

show "C. Créer une commande en envoyant son propre prix : 422, le prix n'est jamais lu" -X POST "$API/v1/orders" -H "$J" -H "Authorization: Bearer $T1" -d "{\"restaurantId\":\"$REST\",\"items\":[{\"dishId\":\"$DISH\",\"quantity\":2}],\"price\":0,\"totalCents\":0}" | hide
echo "commandes en base : $BEFORE avant, $(orders) après"
echo; echo "### C2. La même commande sans les champs de prix : 201, total calculé par le serveur"
curl -s -X POST "$API/v1/orders" -H "$J" -H "Authorization: Bearer $T1" \
  -d "{\"restaurantId\":\"$REST\",\"items\":[{\"dishId\":\"$DISH\",\"quantity\":2}]}" \
  | jq -c '{status, totalCents, items: [.items[] | {quantity, unitPriceCents}]}'
echo "prix du plat en base : $PRICE centimes ; attendu : 2 × $PRICE = $((2 * PRICE)) centimes"

STATUS=$($PSQL -c "SELECT status FROM orders WHERE id = '$ORDER'")
show "D. Un statut de commande qui n'existe pas (le livreur de la commande) : 422" -X PATCH "$API/v1/orders/$ORDER" -H "$J" -H "Authorization: Bearer $TC" -d '{"status":"teleported"}' | hide
echo "statut de la commande en base : avant « $STATUS », après « $($PSQL -c "SELECT status FROM orders WHERE id = '$ORDER'") »"
