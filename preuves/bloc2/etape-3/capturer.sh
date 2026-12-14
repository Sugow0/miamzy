#!/usr/bin/env bash
# Bloc 2, étape 3 : un jeton qu'on ne peut pas modifier (incident 3 du cours, rejoué).
#   API=http://localhost:3100 bash preuves/bloc2/etape-3/capturer.sh > preuves/bloc2/etape-3/captures.txt
set -euo pipefail
cd "$(dirname "$0")/../.."; source ./lib.sh; source ./bloc2/lib.sh

b64url() { base64 | tr -d '=\n' | tr '/+' '_-'; }
b64url_decode() { local s; s=$(tr '_-' '/+' <<<"$1"); while [ $(( ${#s} % 4 )) -ne 0 ]; do s="$s="; done; base64 -d <<<"$s"; }
# call <titre> <jeton> : appel de la route admin-ou-client la plus parlante, la liste des commandes.
call() { show "$1" "$API/v1/orders?limit=1" -H "Authorization: Bearer $2" | sed 's/Bearer [^ ]*/Bearer <jeton ci-dessus>/'; }

TOKEN=$(token_for client1@miamzy.test)
IFS=. read -r HEADER PAYLOAD SIGNATURE <<<"$TOKEN"

echo "# Bloc 2, étape 3 : jetons modifiés à la main"
echo; echo "### Point de départ : le vrai jeton de client1, décodé"
echo "en-tête : $(b64url_decode "$HEADER")"
echo "contenu : $(b64url_decode "$PAYLOAD")"
echo "témoin, avec ce vrai jeton : GET /v1/orders -> $(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $TOKEN" "$API/v1/orders?limit=1")"

FORGED_PAYLOAD=$(b64url_decode "$PAYLOAD" | jq -cj '.role = "admin"' | b64url)
ROLE_CHANGED="$HEADER.$FORGED_PAYLOAD.$SIGNATURE"
echo; echo "### A. Rôle changé à la main (client -> admin), signature d'origine gardée"
echo "contenu forgé : $(b64url_decode "$FORGED_PAYLOAD")"
echo "jeton : $ROLE_CHANGED"
call "A. réponse" "$ROLE_CHANGED"

UNSIGNED="$(printf '{"alg":"none","typ":"JWT"}' | b64url).$FORGED_PAYLOAD."
echo; echo "### B. Jeton sans signature (alg none)"
echo "en-tête forgé : {\"alg\":\"none\",\"typ\":\"JWT\"}, signature vide"
echo "jeton : $UNSIGNED"
call "B. réponse" "$UNSIGNED"

OTHER_KEY=$(cd ../apps/api && bun -e '
  import { sign } from "hono/jwt";
  const p = JSON.parse(process.argv[1]);
  console.log(await sign(p, "une-autre-cle-que-celle-du-serveur-0123456789", "HS256"));
' "$(b64url_decode "$FORGED_PAYLOAD")")
echo; echo "### C. Jeton signé avec une autre clé (même contenu, rôle admin)"
echo "jeton : $OTHER_KEY"
call "C. réponse" "$OTHER_KEY"
