#!/usr/bin/env bash
# Bloc 2 : une image par preuve, rendue depuis captures.txt (déjà commité), comme au TP 1 (D13).
# Prérequis : macOS (sips) et freeze (brew install charmbracelet/tap/freeze).
#   bash preuves/bloc2/images.sh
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

# render <étape> [<numéro>] : lit le texte sur l'entrée standard, écrit etape-<n>/capture[-<numéro>].png.
render() {
  local out="etape-$1/capture${2:+-$2}.png"
  freeze --language text --window --wrap 110 --output "$out" >/dev/null
  if [ "$(sips -g pixelWidth "$out" | awk '/pixelWidth/ {print $2}')" -gt 1800 ]; then
    sips --resampleWidth 1800 "$out" >/dev/null
  fi
  echo "$out"
}

# Étape 1 : « une capture de la table des utilisateurs », avec l'inscription qui la remplit.
section etape-1/captures.txt "A. " "B. " | render 1 1
section etape-1/captures.txt "C. " "D. " "E. " | render 1 2
# Étape 2 : « une capture de la connexion, une d'un appel sans jeton, une d'un appel avec un jeton expiré ».
section etape-2/captures.txt "A. " "B. " | render 2 1
section etape-2/captures.txt "E. " "F. " | render 2 2
section etape-2/captures.txt "G. " "C. " "D. " | render 2 3
# Étape 3 : « les trois requêtes et leurs réponses ».
section etape-3/captures.txt "Point de départ" "A. Rôle" "A. réponse" | render 3 1
section etape-3/captures.txt "B. Jeton" "B. réponse" | render 3 2
section etape-3/captures.txt "C. Jeton" "C. réponse" | render 3 3
# Étape 4 : « deux comptes clients, les mêmes requêtes avec chacun, côte à côte ».
{ sed -n '3,6p' etape-4/captures.txt; echo; section etape-4/captures.txt "A. " "C. "; } | render 4 1
section etape-4/captures.txt "B. " "D. " | render 4 2
# Étape 5 : « les trois appels à la route admin (admin, client, sans jeton) », puis le passage à « livrée ».
section etape-5/captures.txt "A. " "B. " "C. " | render 5 1
section etape-5/captures.txt "D. " "D1. " "D2. " | render 5 2
# Étape 6 : « la série de 6 appels, avec les réponses », puis le journal sans mot de passe.
{ sed -n '3,4p' etape-6/captures.txt; echo; section etape-6/captures.txt "A. " "B. "; } | render 6 1
section etape-6/captures.txt "C. " | render 6 2
# Étape 7 : « les quatre requêtes et leurs réponses ».
section etape-7/captures.txt "A. " "B. " | render 7 1
section etape-7/captures.txt "C. " "C2. " "D. " | render 7 2
# Étape 8 : « les deux recherches et leurs réponses ; la ligne de code qui construit la requête ».
{ sed -n '2,3p' etape-8/captures.txt; echo; section etape-8/captures.txt "A. " "B. "; } | render 8 1
section etape-8/captures.txt "C. " "D. " "E. " "F. " | render 8 2
# Étape 9 : « le résultat d'une recherche de vos secrets dans tout l'historique Git ».
section etape-9/captures.txt "A. " "C. " "D. " | render 9 1
section etape-9/captures.txt "E. " | render 9 2
section etape-9/captures.txt "F. " | render 9 3
# Étape 10 : « les trois appels avec le jeton partenaire » (lire son restaurant, créer et payer, autre restaurant), puis le retrait.
section etape-10/captures.txt "A. " "B. " | render 10 1
section etape-10/captures.txt "C. " "D. " "E. " | render 10 2
section etape-10/captures.txt "F. " "F1. " | render 10 3
# Étape 11 : « la sortie de la commande de test » : la commande unique, puis les attaques une par une.
section etape-11/captures.txt "A. " | render 11 1
section etape-11/captures.txt "B. " | render 11 2
# Étape 12 (bonus) : « trois captures du parcours ». capture-1.png est la page elle-même,
# rendue par Chrome dans capturer.sh ; puis refuser et autoriser, l'accès limité, le retrait.
section etape-12/captures.txt "C. " "D. " "E. " | render 12 2
section etape-12/captures.txt "F. " "G. " "H. " | render 12 3
section etape-12/captures.txt "I. " "J. " "K. " | render 12 4
