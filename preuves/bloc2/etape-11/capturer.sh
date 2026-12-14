#!/usr/bin/env bash
# Bloc 2, étape 11 : les tests de sécurité, lancés par la commande unique du projet.
#   bash preuves/bloc2/etape-11/capturer.sh > preuves/bloc2/etape-11/captures.txt
# Aucune API à lancer : les tests montent l'API en mémoire, sur la base *_test de .env.
# Le rapport JUnit de Bun donne la liste des tests et leur résultat, quel que soit le
# terminal ; il n'est pas versionné (il contient le nom de la machine).
set -euo pipefail
cd "$(dirname "$0")/../../.."
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
REPORT=$TMP/rapport.xml
unxml() { sed -e "s/&apos;/'/g" -e 's/&quot;/"/g' -e 's/&lt;/</g' -e 's/&gt;/>/g' -e 's/&amp;/\&/g'; }
# attr <nom> : valeur de l'attribut XML, vide s'il est absent.
attr() { sed -nE "s/.* $1=\"([^\"]*)\".*/\1/p"; }

echo "# Bloc 2, étape 11 : les attaques du cours, rejouées par les tests"
echo "commit $(git rev-parse --short HEAD)"
echo
echo "### A. Une seule commande lance tous les tests, ceux du TP 1 compris"
echo '$ bun run test -- --reporter=junit --reporter-outfile=<fichier temporaire>'
set +e
bun run test -- --reporter=junit --reporter-outfile="$REPORT" > "$TMP/sortie.txt" 2>&1
code=$?
set -e
grep -E ' [0-9]+ (pass|fail)$|Ran [0-9]+ tests' "$TMP/sortie.txt" | sed -E 's/^@miamzy\/api test: ?//' || true
echo "code de sortie : $code (attendu : 0)"
if [[ ! -s $REPORT ]]; then
  echo "AUCUN RAPPORT : les tests n'ont pas tourné jusqu'au bout. Fin de la preuve."
  exit 1
fi
echo
echo "Tests par fichier (réussis / total) :"
grep -E '^  <testsuite ' "$REPORT" | while read -r line; do
  tests=$(attr tests <<<"$line"); bad=0
  for a in failures errors skipped; do v=$(attr $a <<<"$line"); bad=$((bad + ${v:-0})); done
  printf '  %-34s %3s / %s\n' "$(attr name <<<"$line")" "$((tests - bad))" "$tests"
done
echo
echo "### B. Les attaques, une par règle (apps/api/test/attacks.test.ts)"
echo "Chaque test rejoue l'attaque, vérifie le code d'erreur, et exige une base identique"
echo "avant et après (empreinte de toutes les tables). « ok » : l'attaque est refusée."
# Statut d'un test : <testcase …/> fermé sur lui-même = réussi ; sinon la ligne suivante
# dit <skipped> (ignoré) ou <failure> (échec). Bun encode deux fois le nom du describe
# (`&amp;apos;`) : d'où le double unxml.
pending=0
grep -A1 -E '<testcase .*file="test/attacks.test.ts"' "$REPORT" | grep -v '^--$' | while read -r line; do
  if [[ $line == *"<testcase "* ]]; then
    printf '%s\t%s\t' "$(attr classname <<<"$line" | unxml | unxml)" "$(attr name <<<"$line" | unxml)"
    if [[ $line == */\> ]]; then printf 'ok\n'; pending=0; else pending=1; fi
  elif ((pending)); then
    if [[ $line == *"<skipped"* ]]; then printf 'ignoré\n'; else printf 'ÉCHEC\n'; fi
    pending=0
  fi
done | awk -F'\t' '$1 != prev { print ""; print $1; prev = $1 } { printf "  %-6s %s\n", $3, $2 }' > "$TMP/attaques.txt"
cat "$TMP/attaques.txt"
echo
# Les attaques sont les tests des describe « règle … » ; le témoin n'en est pas une.
total=$(awk '/^règle/{r=1;next} /^[^ ]/{r=0} r && /^  /' "$TMP/attaques.txt" | grep -c . || true)
refused=$(awk '/^règle/{r=1;next} /^[^ ]/{r=0} r && /^  ok /' "$TMP/attaques.txt" | grep -c . || true)
rules=$(grep -c '^règle' "$TMP/attaques.txt" || true)
echo "attaques rejouées : $total sur $rules règles (au moins 6 demandées), refusées comme attendu : $refused (attendu : toutes)"
[[ $total -gt 0 && $refused -eq $total && $code -eq 0 ]] || { echo "PREUVE EN ÉCHEC"; exit 1; }
