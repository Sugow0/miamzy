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
attr() { sed -E "s/.* $1=\"([^\"]*)\".*/\1/"; }

echo "# Bloc 2, étape 11 : les attaques du cours, rejouées par les tests"
echo "commit $(git rev-parse --short HEAD)"
echo
echo "### A. Une seule commande lance tous les tests, ceux du TP 1 compris"
echo '$ bun run test -- --reporter=junit --reporter-outfile=<fichier temporaire>'
set +e
bun run test -- --reporter=junit --reporter-outfile="$REPORT" > "$TMP/sortie.txt" 2>&1
code=$?
set -e
grep -E ' [0-9]+ (pass|fail)$|Ran [0-9]+ tests' "$TMP/sortie.txt" | sed -E 's/^@miamzy\/api test: ?//'
echo "code de sortie : $code (attendu : 0)"
echo
echo "Tests par fichier (réussis / total) :"
grep -E '^  <testsuite ' "$REPORT" | while read -r line; do
  tests=$(attr tests <<<"$line"); failures=$(attr failures <<<"$line")
  printf '  %-34s %3s / %s\n' "$(attr name <<<"$line")" "$((tests - failures))" "$tests"
done
echo
echo "### B. Les attaques, une par règle (apps/api/test/attacks.test.ts)"
echo "Chaque test rejoue l'attaque, vérifie le code d'erreur, et exige une base identique"
echo "avant et après (empreinte de toutes les tables). « ok » : l'attaque est refusée."
# Une ligne <testcase …/> (fermée sur elle-même) est un test réussi ; sinon il contient <failure>.
# Bun encode deux fois le nom du describe (`&amp;apos;`) : d'où le double unxml.
grep -E '<testcase .*file="test/attacks.test.ts"' "$REPORT" | while read -r line; do
  status=ok; [[ $line == */\> ]] || status=ÉCHEC
  printf '%s\t%s\t%s\n' "$(attr classname <<<"$line" | unxml | unxml)" "$status" "$(attr name <<<"$line" | unxml)"
done | awk -F'\t' '$1 != prev { print ""; print $1; prev = $1 } { printf "  %-5s %s\n", $2, $3 }'
echo
# Les attaques sont les tests des describe « règle … » ; le témoin n'en est pas une.
attacks=$(grep -E '<testcase .*file="test/attacks.test.ts"' "$REPORT" | grep -E 'classname="r(è|&[a-z]+;)gle ' || true)
total=$(grep -c . <<<"$attacks" || true)
failed=$(grep -cv '/>$' <<<"$attacks" || true)
rules=$(attr classname <<<"$attacks" | unxml | unxml | cut -d: -f1 | sort -u | grep -c . || true)
echo "attaques rejouées : $total sur $rules règles (au moins 6 demandées), refusées comme attendu : $((total - failed)) (attendu : toutes)"
