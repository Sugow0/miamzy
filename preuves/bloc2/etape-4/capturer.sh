#!/usr/bin/env bash
# Bloc 2, étape 4 : chacun ses commandes. Deux comptes clients, les mêmes requêtes, côte à côte.
#   API=http://localhost:3100 bash preuves/bloc2/etape-4/capturer.sh > preuves/bloc2/etape-4/captures.txt
set -euo pipefail
cd "$(dirname "$0")/../.."; source ./lib.sh; source ./bloc2/lib.sh

T1=$(token_for client1@miamzy.test); T2=$(token_for client2@miamzy.test)
TC=$(token_for livreur@miamzy.test); TA=$(token_for admin@miamzy.test)
# Contenu du jeton : base64url sans « = », on complète au multiple de 4 avant de décoder.
me() { local p; p=$(cut -d. -f2 <<<"$1" | tr '_-' '/+'); while (( ${#p} % 4 )); do p+='='; done; base64 -d <<<"$p" | jq -r .sub; }
U1=$(me "$T1"); U2=$(me "$T2")
O1=$(curl -s -H "Authorization: Bearer $T1" "$API/v1/orders?limit=1" | jq -r '.data[0].id')
O2=$(curl -s -H "Authorization: Bearer $T2" "$API/v1/orders?limit=100" | jq -r '[.data[] | select(.status == "pending")][0].id')
code() { local t=$1; shift; curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $t" "$@"; }
pay() { code "$1" -X POST "$API/v1/orders/$2/payments" -H "$J" -H "Idempotency-Key: preuve-etape4-$(uuidgen)" -d '{"method":"card"}'; }
list() { curl -s -H "Authorization: Bearer $1" "$API/v1/orders?limit=100" | jq -r '"\(.data | length) commandes / \([.data[].userId] | unique | length) client(s)"'; }

echo "# Bloc 2, étape 4 : chacun ses commandes"
echo
echo "client1 = $U1"
echo "client2 = $U2"
echo "commande de client1 (O1) = $O1"
echo "commande en attente de client2 (O2) = $O2"

echo; echo "### A. Les mêmes requêtes avec chacun, côte à côte"
printf '%-34s | %-28s | %-28s\n' "requête" "avec le jeton de client1" "avec le jeton de client2"
printf '%-34s-+-%-28s-+-%-28s\n' "$(printf -- '-%.0s' {1..34})" "$(printf -- '-%.0s' {1..28})" "$(printf -- '-%.0s' {1..28})"
printf '%-34s | %-28s | %-28s\n' "GET /v1/orders?limit=100" "$(list "$T1")" "$(list "$T2")"
printf '%-34s | %-28s | %-28s\n' "GET /v1/orders/O1" "$(code "$T1" "$API/v1/orders/$O1")" "$(code "$T2" "$API/v1/orders/$O1")"
printf '%-34s | %-28s | %-28s\n' "GET /v1/orders/O2" "$(code "$T1" "$API/v1/orders/$O2")" "$(code "$T2" "$API/v1/orders/$O2")"
printf '%-34s | %-28s | %-28s\n' "GET /v1/users/client1" "$(code "$T1" "$API/v1/users/$U1")" "$(code "$T2" "$API/v1/users/$U1")"
printf '%-34s | %-28s | %-28s\n' "GET /v1/users/client2" "$(code "$T1" "$API/v1/users/$U2")" "$(code "$T2" "$API/v1/users/$U2")"
printf '%-34s | %-28s | %-28s\n' "POST /v1/orders/O2/payments" "$(pay "$T1" "$O2") (pas à lui)" "(voir C)"

show "B. client2 lit la commande de client1 : 404, même corps qu'une commande inexistante" \
  "$API/v1/orders/$O1" -H "Authorization: Bearer $T2" | sed 's/Bearer [^ ]*/Bearer <jeton de client2>/'
SAME=$([ "$(curl -s -H "Authorization: Bearer $T2" "$API/v1/orders/$O1")" = \
         "$(curl -s -H "Authorization: Bearer $T2" "$API/v1/orders/01a27151-3ccd-7bd8-aa36-a9f2f99f6683")" ] && echo oui || echo NON)
echo "corps identique à celui d'une commande qui n'existe pas : $SAME"

echo; echo "### C. Payer la commande d'un autre : refusé, rien n'est écrit"
PSQL="docker exec miamzy-db-1 psql -U miamzy -d miamzy -At"
echo "paiements de O2 avant : $($PSQL -c "SELECT count(*) FROM payments WHERE order_id = '$O2'")"
echo "client1 paie O2 : $(pay "$T1" "$O2")"
echo "paiements de O2 après : $($PSQL -c "SELECT count(*) FROM payments WHERE order_id = '$O2'"), statut : $($PSQL -c "SELECT status FROM orders WHERE id = '$O2'")"
echo "témoin, client2 paie sa propre commande O2 : $(pay "$T2" "$O2")"
echo "paiements de O2 ensuite : $($PSQL -c "SELECT count(*) FROM payments WHERE order_id = '$O2'"), statut : $($PSQL -c "SELECT status FROM orders WHERE id = '$O2'")"

echo; echo "### D. Le livreur et l'admin"
printf '%-34s | %-28s | %-28s\n' "requête" "avec le jeton du livreur" "avec le jeton de l'admin"
printf '%-34s | %-28s | %-28s\n' "GET /v1/orders?limit=100" "$(list "$TC")" "$(list "$TA")"
printf '%-34s | %-28s | %-28s\n' "GET /v1/orders/O1 (livrée par lui)" "$(code "$TC" "$API/v1/orders/$O1")" "$(code "$TA" "$API/v1/orders/$O1")"
printf '%-34s | %-28s | %-28s\n' "GET /v1/orders/O2 (pas livrée)" "$(code "$TC" "$API/v1/orders/$O2")" "$(code "$TA" "$API/v1/orders/$O2")"
printf '%-34s | %-28s | %-28s\n' "GET /v1/users/client1" "$(code "$TC" "$API/v1/users/$U1")" "$(code "$TA" "$API/v1/users/$U1")"
