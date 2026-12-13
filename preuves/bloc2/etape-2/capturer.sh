#!/usr/bin/env bash
# Bloc 2, étape 2 : une connexion qui rend un jeton.
# L'API doit tourner avec une durée de vie courte pour montrer l'expiration :
#   JWT_TTL_SECONDS=2 PORT=3100 bun --env-file=.env apps/api/src/index.ts
#   API=http://localhost:3100 bash preuves/bloc2/etape-2/capturer.sh > preuves/bloc2/etape-2/captures.txt
set -euo pipefail
cd "$(dirname "$0")/../.."; source ./lib.sh; source ./bloc2/lib.sh
EMAIL="preuve-$(date +%s)@example.test"
PASSWORD="mot de passe de la preuve 2"
sign_up "$EMAIL" "$PASSWORD"
ANY_ID=01a27151-3ccd-7bd8-aa36-a9f2f99f6683

echo "# Bloc 2, étape 2 : connexion et jeton (durée de vie réglée à 2 secondes pour la preuve)"

show "A. Connexion avec les bons identifiants : 201 et un jeton signé" -X POST "$API/v1/tokens" -H "$J" \
  -d "{\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\"}"
TOKEN=$(token_for "$EMAIL" "$PASSWORD")

echo; echo "### B. Contenu du jeton (base64, lisible sans la clé)"
echo "en-tête : $(cut -d. -f1 <<<"$TOKEN" | base64 -d 2>/dev/null)"
PAYLOAD=$(cut -d. -f2 <<<"$TOKEN" | tr '_-' '/+'); while [ $(( ${#PAYLOAD} % 4 )) -ne 0 ]; do PAYLOAD="$PAYLOAD="; done
echo "contenu : $(base64 -d <<<"$PAYLOAD")"
echo "durée de vie (exp - iat) : $(base64 -d <<<"$PAYLOAD" | jq '.exp - .iat') secondes"

show "C. Mauvais mot de passe : 401" -X POST "$API/v1/tokens" -H "$J" \
  -d "{\"email\":\"$EMAIL\",\"password\":\"pas le bon mot de passe\"}"
show "D. Compte inexistant : 401, même message" -X POST "$API/v1/tokens" -H "$J" \
  -d "{\"email\":\"personne-$EMAIL\",\"password\":\"$PASSWORD\"}"
WRONG=$(curl -s -X POST "$API/v1/tokens" -H "$J" -d "{\"email\":\"$EMAIL\",\"password\":\"pas le bon mot de passe\"}")
NOBODY=$(curl -s -X POST "$API/v1/tokens" -H "$J" -d "{\"email\":\"personne-$EMAIL\",\"password\":\"$PASSWORD\"}")
echo "corps identiques au caractère près : $([ "$WRONG" = "$NOBODY" ] && echo oui || echo NON)"

echo; echo "### E. Les routes du TP 1 sans jeton"
for route in "GET /v1/orders" "GET /v1/orders/$ANY_ID" "POST /v1/orders" "POST /v1/orders/$ANY_ID/payments" "GET /v1/users/$ANY_ID"; do
  set -- $route
  printf '%-4s %-62s -> %s\n' "$1" "$2" "$(curl -s -o /dev/null -w '%{http_code}' -X "$1" "$API$2" -H "$J" -d '{}')"
done
show "F. Exemple : GET /v1/orders sans jeton" "$API/v1/orders"

echo; echo "### G. Un jeton neuf (durée de vie 2 s) : accepté tout de suite, refusé une fois expiré"
TOKEN=$(token_for "$EMAIL" "$PASSWORD")
echo "tout de suite : $(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $TOKEN" "$API/v1/orders?limit=1")"
sleep 3
echo "3 secondes plus tard (\$ curl -si -H 'Authorization: Bearer <jeton>' $API/v1/orders) :"
curl -si -H "Authorization: Bearer $TOKEN" "$API/v1/orders" | tr -d '\r' | sed -n '1p'
curl -s -H "Authorization: Bearer $TOKEN" "$API/v1/orders" | jq .
