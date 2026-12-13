#!/usr/bin/env bash
# Bloc 2, étape 6 : une connexion qu'on ne peut pas forcer.
# L'API doit avoir été (re)démarrée juste avant, son journal écrit dans $LOG :
#   PORT=3100 RATE_LIMIT_CAPACITY=100000 bun --env-file=.env apps/api/src/index.ts > "$LOG" 2>&1 &
#   API=http://localhost:3100 LOG=<journal> bash preuves/bloc2/etape-6/capturer.sh > preuves/bloc2/etape-6/captures.txt
set -euo pipefail
SELF="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
cd "$(dirname "$0")/../.."; source ./lib.sh; source ./bloc2/lib.sh
: "${LOG:?LOG doit désigner le journal de l’API}"

# Compte de preuve au mot de passe jetable (D16 : jamais DEMO_PASSWORD dans une capture).
EMAIL="nina.force-brute@miamzy.test"; GOOD="le bon mot de passe de Nina"
sign_up "$EMAIL" "$GOOD"
attempt() { curl -si -X POST "$API/v1/tokens" -H "$J" -d "{\"email\":\"$EMAIL\",\"password\":\"$1\"}" | tr -d '\r'; }

echo "# Bloc 2, étape 6 : anti force brute sur POST /v1/tokens"
echo "compte attaqué : $EMAIL (créé par ce script)"

echo; echo "### A. La série de 6 appels avec un mauvais mot de passe"
for i in 1 2 3 4 5 6; do
  out=$(attempt "essai-faux-$i")
  status=$(sed -n '1s/^HTTP\/1.1 //p' <<<"$out")
  retry=$(sed -n 's/^Retry-After: //Ip' <<<"$out")
  code=$(printf '%s' "${out#*$'\n\n'}" | jq -r '.error.code')
  printf 'appel %s, mot de passe essai-faux-%s : %-21s %-20s%s\n' "$i" "$i" "$status" "$code" "${retry:+ Retry-After: $retry}"
done

show "B. Pendant le blocage, le BON mot de passe : 429 quand même" -X POST "$API/v1/tokens" -H "$J" \
  -d "{\"email\":\"$EMAIL\",\"password\":\"$GOOD\"}"

echo; echo "### C. Le journal du serveur pendant l'attaque"
grep '\[connexion\]' "$LOG"
failures=$(grep -c '\[connexion\] échec' "$LOG" || true)
with_password=$(grep -c 'essai-faux-' "$LOG" || true)
with_email=$(grep -cF "$EMAIL" "$LOG" || true)
control=$(grep -c 'essai-faux-' "$SELF" || true)
echo
echo "lignes « [connexion] échec » : $failures (attendu : 5 pour les appels 1 à 5, le 6e est refusé avant toute vérification)"
echo "lignes du journal contenant un mot de passe tenté (essai-faux-) : $with_password"
echo "lignes du journal contenant l'e-mail tapé : $with_email"
echo "témoin, la même recherche dans ce script, qui envoie ces mots de passe : $control ligne(s)"
