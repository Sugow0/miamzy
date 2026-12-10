#!/usr/bin/env bash
# Une image par étape : rend en PNG le passage le plus parlant de la preuve texte.
# L'image est rendue depuis captures.txt (déjà commité) et non depuis une nouvelle
# exécution : elle montre donc exactement les mêmes identifiants et les mêmes chiffres.
# Prérequis : macOS (sips) et freeze (https://github.com/charmbracelet/freeze, brew install charmbracelet/tap/freeze).
#   bash preuves/images.sh
set -euo pipefail
cd "$(dirname "$0")"
command -v freeze >/dev/null || { echo "freeze est introuvable : brew install charmbracelet/tap/freeze" >&2; exit 1; }

# section <fichier> <début de titre>... : chaque bloc « ### titre » jusqu'au bloc suivant.
section() {
  local file=$1; shift
  for title in "$@"; do
    awk -v t="### $title" 'index($0, t) == 1 { on = 1; print; next } /^### / { on = 0 } on' "$file"
  done
}

# render <étape> [<numéro>] : lit le texte sur l'entrée standard, écrit etape-<n>/capture.png,
# ou etape-<n>/capture-<numéro>.png quand l'énoncé demande plusieurs captures pour l'étape.
# freeze rend en résolution « Retina » (jusqu'à 4 000 px de large, plus de 1 Mo par image) :
# sips, fourni avec macOS, ramène la largeur à 1 800 px, encore lisible et environ 4 fois plus léger.
render() {
  local out="etape-$1/capture${2:+-$2}.png"
  freeze --language text --window --wrap 110 --output "$out" >/dev/null
  if [ "$(sips -g pixelWidth "$out" | awk '/pixelWidth/ {print $2}')" -gt 1800 ]; then
    sips --resampleWidth 1800 "$out" >/dev/null
  fi
  echo "$out"
}

# Étape 8 : le résumé des tests verts puis de chaque sabotage (compteurs et tests en échec).
tests_summary() {
  for f in etape-8/tests-verts.txt etape-8/sabotage-*.txt; do
    if [ "$f" = etape-8/tests-verts.txt ]; then echo "### Référence : code non modifié"
    else sed -n '1s/^# /### /p' "$f"; fi
    sed -e 's/^@miamzy\/api test: //' -e 's/ \[[0-9.]*ms\]$//' "$f" |
      grep -E '^ *[0-9]+ (pass|fail)$|^\(fail\)' | sed 's/^ *//'
    echo
  done
}

# Le choix des passages suit la preuve demandée par l'énoncé pour chaque étape.
cat etape-0/captures.txt | render 0
# Étape 1 : « une capture de chaque route ».
for n in 1 2 3 4 5; do section etape-1/captures.txt "$n. " | render 1 "$n"; done
# Étape 2 : « trois captures de trois erreurs différentes, même forme ».
section etape-2/captures.txt "A. " | render 2 1
section etape-2/captures.txt "B. " | render 2 2
section etape-2/captures.txt "C. " "Vérification" | render 2 3
# Étape 3 : la demande à 100 000 éléments (C), avec les autres bornes.
cat etape-3/captures.txt | render 3
# Étape 4 : les 3 réponses côte à côte et la table des paiements (A), autre clé (B, C), sans clé (E).
section etape-4/captures.txt "A. " "B. " "C. " "E. " | render 4
cat etape-5/captures.txt | render 5
cat etape-6/captures.txt | render 6
# Étape 7 : la même commande sans code promo, puis avec.
section etape-7/captures.txt "A. " "B. " | render 7
tests_summary | render 8
