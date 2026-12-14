#!/usr/bin/env bash
# Bloc 2, étape 12 (bonus) : l'écran d'autorisation.
#   API=http://localhost:3112 bash preuves/bloc2/etape-12/capturer.sh > preuves/bloc2/etape-12/captures.txt
# Prérequis : migration `oauth` appliquée (bun run db:migrate), API lancée avec
# RATE_LIMIT_CAPACITY=100000, Google Chrome installé (capture-1.png : la vraie page,
# rendue par Chrome sans interface). Aucun jeton, code ni secret n'est affiché
# (<jeton>, <code>, <secret>) ; le compte de preuve a un mot de passe jetable.
# Laisse en base : une application et un compte de preuve, ses deux commandes, et
# deux accords, retirés tous les deux (le premier par le code rejoué en E, le
# second en J) ; voir D42.
set -euo pipefail
cd "$(dirname "$0")/../.."; source ./lib.sh; source ./bloc2/lib.sh
ROOT=$(cd .. && pwd)
HERE="$ROOT/preuves/bloc2/etape-12"
PSQL="docker exec miamzy-db-1 psql -U miamzy -d miamzy -At"
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
REDIRECT="http://localhost:8765/retour"
STATE="etat-$RANDOM"

hide() { sed -E 's/Bearer [A-Za-z0-9._-]+/Bearer <jeton>/; s/(code=)[A-Za-z0-9_-]+/\1<code>/'; }
# show_cmd : la commande tapée (`bun run oauth:register …`), pas les deux lignes que
# Bun affiche en déléguant au workspace.
show_cmd() { sed -E '/^\$ bun --env-file/d; s/^\$ cd apps\/api \&\& /$ /'; }
# payload <jeton> : la partie du milieu, décodée (base64url complété à la bonne longueur).
payload() {
  local p; p=$(cut -d. -f2 <<<"$1" | tr '_-' '/+')
  while [ $(( ${#p} % 4 )) -ne 0 ]; do p="$p="; done
  base64 -d <<<"$p"
}
# status_and_location <fichier d'en-têtes> : la ligne de statut et l'en-tête Location, code masqué.
status_and_location() { tr -d '\r' < "$1" | sed -n '1p;/^location:/Ip' | hide; }

echo "# Bloc 2, étape 12 (bonus) : l'écran d'autorisation"

echo; echo "### A. Enregistrer l'application (script d'administration, une fois)"
(cd "$ROOT" && bun run oauth:register "Stats Repas (preuve)" "$REDIRECT") > "$TMP/app" 2> "$TMP/msg"
show_cmd < "$TMP/msg"
CID=$(sed -n 's/^client_id=//p' "$TMP/app"); SECRET=$(sed -n 's/^client_secret=//p' "$TMP/app")
echo "client_id=$CID"
echo "client_secret=<secret> (${#SECRET} caractères, affiché une seule fois par le script, jamais ici)"
echo "ligne en base : $($PSQL -c "SELECT name || ' | ' || redirect_uri || ' | secret_hash ' || left(secret_hash, 10) || '…' FROM oauth_clients WHERE id = '$CID'")"

URL="$API/v1/oauth/authorize?client_id=$CID&redirect_uri=$REDIRECT&state=$STATE&scope=orders:read"
echo; echo "### B. L'application envoie le client sur la page d'autorisation"
echo "\$ curl -si '$URL'"
curl -si "$URL" | tr -d '\r' > "$TMP/page"
sed -n '1p;/^content-type:/Ip;/^content-security-policy:/Ip;/^x-frame-options:/Ip;/^cache-control:/Ip' "$TMP/page"
echo "titre de la page : $(grep -o '<h1>.*</h1>' "$TMP/page")"
echo "boutons : $(grep -o '>[A-Za-z]*</button>' "$TMP/page" | tr -d '<>/' | sed 's/button//' | paste -sd' ' -)"
echo "balises <script> dans la page : $(grep -c '<script' "$TMP/page" || true)"
"$CHROME" --headless=new --disable-gpu --hide-scrollbars --user-data-dir="$TMP/chrome" \
  --window-size=900,700 --screenshot="$HERE/capture-1.png" "$URL" > /dev/null 2>&1
echo "capture-1.png : la même adresse ouverte dans Chrome ($(sips -g pixelWidth -g pixelHeight "$HERE/capture-1.png" | awk '/pixel/ {print $2}' | paste -sd'x' -) pixels)"

EMAIL="preuve-e12-$(date +%s)@example.test"; PW=$(openssl rand -hex 12)
sign_up "$EMAIL" "$PW"
ME=$($PSQL -c "SELECT id FROM users WHERE email = '$EMAIL'")
CLIENT=$(token_for "$EMAIL" "$PW")
DISH=$($PSQL -c "SELECT id || ' ' || restaurant_id FROM dishes ORDER BY id LIMIT 1")
for _ in 1 2; do
  curl -s -o /dev/null -X POST "$API/v1/orders" -H "$J" -H "Authorization: Bearer $CLIENT" \
    -d "{\"restaurantId\":\"${DISH#* }\",\"items\":[{\"dishId\":\"${DISH%% *}\",\"quantity\":1}]}"
done
echo; echo "compte de preuve (client, mot de passe jetable) : $ME, $($PSQL -c "SELECT count(*) FROM orders WHERE user_id = '$ME'") commandes"

# consent <decision> : le formulaire tel que le navigateur l'envoie.
consent() {
  curl -s -D "$TMP/headers" -o /dev/null -X POST "$API/v1/oauth/authorize" \
    --data-urlencode "client_id=$CID" --data-urlencode "redirect_uri=$REDIRECT" \
    --data-urlencode "state=$STATE" --data-urlencode "scope=orders:read" \
    --data-urlencode "decision=$1" --data-urlencode "email=$EMAIL" --data-urlencode "password=$PW"
}
FORM="client_id=$CID redirect_uri=$REDIRECT state=$STATE scope=orders:read email=$EMAIL password=<mot de passe jetable>"

echo; echo "### C. Refuser : retour vers l'application, error=access_denied, aucun accord"
echo "\$ curl -si -X POST $API/v1/oauth/authorize (formulaire : $FORM decision=deny)"
consent deny; status_and_location "$TMP/headers"
echo "accords en base pour ce compte : $($PSQL -c "SELECT count(*) FROM oauth_grants WHERE user_id = '$ME'")"

echo; echo "### D. Autoriser : 302 vers l'application, avec un code et le même state"
echo "\$ curl -si -X POST $API/v1/oauth/authorize (formulaire : $FORM decision=allow)"
consent allow; status_and_location "$TMP/headers"
CODE=$(tr -d '\r' < "$TMP/headers" | sed -n 's/^[Ll]ocation: .*[?&]code=\([^&]*\).*/\1/p')
echo "code : <code> (${#CODE} caractères) ; en base, seule son empreinte : $($PSQL -c "SELECT count(*) FROM oauth_codes WHERE code_hash = encode(sha256('$CODE'::bytea), 'hex')") ligne(s), $($PSQL -c "SELECT count(*) FROM oauth_codes WHERE code_hash = '$CODE'") avec le code en clair"
echo "accord en base : $($PSQL -c "SELECT g.id || ' | ' || c.name || ' | ' || g.scope || ' | revoked_at ' || coalesce(g.revoked_at::text, 'NULL') FROM oauth_grants g JOIN oauth_clients c ON c.id = g.client_id WHERE g.user_id = '$ME'")"

echo; echo "### E. Le serveur de l'application échange le code : jeton délégué"
echo "\$ curl -si -X POST $API/v1/oauth/token -d grant_type=authorization_code -d code=<code> -d redirect_uri=$REDIRECT -d client_id=$CID -d client_secret=<secret>"
token_request() {
  curl -si -X POST "$API/v1/oauth/token" -d grant_type=authorization_code -d "code=$CODE" \
    --data-urlencode "redirect_uri=$REDIRECT" -d "client_id=$CID" -d "client_secret=$SECRET" | tr -d '\r'
}
token_request > "$TMP/token"
sed -n '1p;/^cache-control:/Ip' "$TMP/token"
BODY=$(sed '1,/^$/d' "$TMP/token")
TD=$(jq -r .access_token <<<"$BODY")
jq '.access_token = "<jeton>"' <<<"$BODY"
echo "contenu décodé du jeton :"
payload "$TD" | jq '{sub, role, scope, userId, "exp - iat (secondes)": (.exp - .iat)}'
token_request > "$TMP/again"
echo "le même code une seconde fois : $(sed -n '1p' "$TMP/again") $(sed '1,/^$/d' "$TMP/again" | jq -r .error.code)"
echo "  (un code rejoué retire l'accord : on refait D et E pour la suite)"
consent allow; CODE=$(tr -d '\r' < "$TMP/headers" | sed -n 's/^[Ll]ocation: .*[?&]code=\([^&]*\).*/\1/p')
TD=$(token_request | sed '1,/^$/d' | jq -r .access_token)
GRANT=$(payload "$TD" | jq -r .sub)

show "F. Avec ce jeton, lire les commandes du client : 200" "$API/v1/users/$ME/orders" -H "Authorization: Bearer $TD" | hide
echo "commandes du compte en base : $($PSQL -c "SELECT count(*) FROM orders WHERE user_id = '$ME'")"

OTHER=$($PSQL -c "SELECT user_id FROM orders WHERE user_id <> '$ME' ORDER BY id LIMIT 1")
show "G. Avec ce jeton, les commandes d'un autre client : 404" "$API/v1/users/$OTHER/orders" -H "Authorization: Bearer $TD" | hide

ORDERS_BEFORE=$($PSQL -c "SELECT count(*) FROM orders")
show "H. Avec ce jeton, créer une commande : 403" -X POST "$API/v1/orders" -H "$J" -H "Authorization: Bearer $TD" \
  -d "{\"restaurantId\":\"${DISH#* }\",\"items\":[{\"dishId\":\"${DISH%% *}\",\"quantity\":1}]}" | hide
echo "commandes en base : $ORDERS_BEFORE avant, $($PSQL -c "SELECT count(*) FROM orders") après"

show "I. Le client (son propre jeton de compte) liste ses accords" "$API/v1/users/$ME/grants" -H "Authorization: Bearer $CLIENT" | hide

# Pas `show` : une réponse 204 n'a pas de corps à passer à jq.
echo; echo "### J. Le client (son jeton de compte) retire l'accord du jeton de F : 204"
echo "\$ curl -si -X DELETE $API/v1/users/$ME/grants/$GRANT -H Authorization: Bearer <jeton>"
curl -si -X DELETE "$API/v1/users/$ME/grants/$GRANT" -H "Authorization: Bearer $CLIENT" | tr -d '\r' | sed -n '1p'
echo "(aucun corps)"
echo "accords en base pour ce compte : $($PSQL -c "SELECT string_agg(id || ' revoked_at ' || coalesce(to_char(revoked_at, 'YYYY-MM-DD HH24:MI:SS'), 'NULL'), ' ; ' ORDER BY id) FROM oauth_grants WHERE user_id = '$ME'")"

show "K. Le même appel qu'en F, avec le même jeton : 401 TOKEN_REVOKED" "$API/v1/users/$ME/orders" -H "Authorization: Bearer $TD" | hide
echo "le compte du client, lui, continue : GET /v1/orders -> $(curl -s -o /dev/null -w '%{http_code}' "$API/v1/orders" -H "Authorization: Bearer $CLIENT")"
