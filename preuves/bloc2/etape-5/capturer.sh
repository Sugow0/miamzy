#!/usr/bin/env bash
# Bloc 2, étape 5 : des routes réservées.
#   API=http://localhost:3100 bash preuves/bloc2/etape-5/capturer.sh > preuves/bloc2/etape-5/captures.txt
set -euo pipefail
cd "$(dirname "$0")/../.."; source ./lib.sh; source ./bloc2/lib.sh
PSQL="docker exec miamzy-db-1 psql -U miamzy -d miamzy -At"
TA=$(token_for admin@miamzy.test); T1=$(token_for client1@miamzy.test); TC=$(token_for livreur@miamzy.test)
hide() { sed -E 's/Bearer [A-Za-z0-9._-]+/Bearer <jeton>/'; }

echo "# Bloc 2, étape 5 : routes réservées"

echo; echo "### A. GET /v1/admin/orders avec le jeton de l'admin : 200, tous les clients"
curl -si -H "Authorization: Bearer $TA" "$API/v1/admin/orders?limit=100" | tr -d '\r' | sed -n '1p'
curl -s -H "Authorization: Bearer $TA" "$API/v1/admin/orders?limit=100" \
  | jq -r '"\(.data | length) commandes sur cette page, \([.data[].userId] | unique | length) clients différents, page suivante : \(.nextCursor != null)"'
echo "(pour comparer, client1 avec GET /v1/orders : $(curl -s -H "Authorization: Bearer $T1" "$API/v1/orders?limit=100" | jq -r '"\(.data | length) commandes, \([.data[].userId] | unique | length) client"'))"

show "B. GET /v1/admin/orders avec le jeton d'un client : 403" "$API/v1/admin/orders" -H "Authorization: Bearer $T1" | hide
show "C. GET /v1/admin/orders sans jeton : 401" "$API/v1/admin/orders"

ORDER=$($PSQL -c "SELECT o.id FROM orders o
  JOIN users courier ON courier.id = o.courier_id JOIN users owner ON owner.id = o.user_id
  WHERE courier.email = 'livreur@miamzy.test' AND owner.email = 'client1@miamzy.test' AND o.status = 'paid'
  ORDER BY o.id DESC LIMIT 1")
# Sans commande payée à livrer (preuve déjà rejouée sans reseed), on s'arrête : la
# suite enverrait ses requêtes sur /v1/orders/ et « réussirait » sans rien prouver.
[ -n "$ORDER" ] || { echo "aucune commande payée de client1 livrée par le livreur : relancer bun run db:seed" >&2; exit 1; }
echo; echo "### D. Passer une commande à « livrée » : le livreur oui, le client non"
echo "commande $ORDER : $($PSQL -c "SELECT 'client ' || owner.email || ', livreur ' || courier.email || ', statut ' || o.status FROM orders o JOIN users owner ON owner.id = o.user_id JOIN users courier ON courier.id = o.courier_id WHERE o.id = '$ORDER'")"
show "D1. le client (propriétaire de la commande) tente PATCH status=delivered : 403" -X PATCH "$API/v1/orders/$ORDER" -H "$J" -H "Authorization: Bearer $T1" -d '{"status":"delivered"}' | hide
echo "statut en base après la tentative du client : $($PSQL -c "SELECT status FROM orders WHERE id = '$ORDER'")"
echo; echo "### D2. le livreur : 200"
curl -si -X PATCH "$API/v1/orders/$ORDER" -H "$J" -H "Authorization: Bearer $TC" -d '{"status":"delivered"}' | tr -d '\r' | sed -n '1p'
echo "statut en base : $($PSQL -c "SELECT status FROM orders WHERE id = '$ORDER'")"
echo "le livreur recommence : $(curl -s -o /dev/null -w '%{http_code}' -X PATCH "$API/v1/orders/$ORDER" -H "$J" -H "Authorization: Bearer $TC" -d '{"status":"delivered"}') (déjà livrée)"
