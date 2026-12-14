#!/usr/bin/env bash
# Bloc 2, étape 9 : aucun secret dans le code ni dans l'historique Git.
# Ni l'API ni la base : le script lit .env et l'historique de toutes les branches.
#   bash preuves/bloc2/etape-9/capturer.sh > preuves/bloc2/etape-9/captures.txt
# Les valeurs de .env ne sont JAMAIS affichées : seulement leur nom, leur longueur
# et leur nombre d'occurrences. Elles passent à grep par un fichier temporaire
# (grep -f), jamais en argument d'une commande.
set -euo pipefail
cd "$(dirname "$0")/../../.."
[ -f .env ] || { echo ".env introuvable : bun run setup:env" >&2; exit 1; }

WORK=$(mktemp -d)
chmod 700 "$WORK"
trap 'rm -rf "$WORK"' EXIT

OLD_DB_PASSWORD=miamzy_dev # l'ancien mot de passe de développement, public (D35)
SECRETS=(JWT_SECRET DEMO_PASSWORD DB_PASSWORD)

# --- Ce qu'on fouille -------------------------------------------------------
# 1. Chaque version de chaque fichier jamais commité, sur toutes les branches et
#    étiquettes (locales et distantes) : un fichier par version (blob).
mkdir "$WORK/blobs"
git rev-list --all --objects | cut -d' ' -f1 |
  git cat-file --batch-check='%(objectname) %(objecttype)' |
  awk '$2 == "blob" { print $1 }' > "$WORK/blob-ids"
while read -r blob; do git cat-file blob "$blob" > "$WORK/blobs/$blob"; done < "$WORK/blob-ids"
# 2. Tous les messages de commit.
git log --all --format='%B' > "$WORK/messages"
# 3. Chaque ligne ajoutée par chaque commit (fusions comprises) : commit, fichier, ligne.
#    Un en-tête de fichier est un « +++ b/… » (ou « +++ /dev/null ») juste après
#    un « --- », dans l'en-tête d'un diff (entre « diff --git » et le premier
#    « @@ ») : une ligne ajoutée qui commence par « ++ » n'en est pas un.
git log --all -p --diff-merges=first-parent --format='@@commit %h' |
  awk '/^@@commit / { c = $2; f = ""; head = 0; prev = $0; next }
       /^diff --git / { head = 1 }
       /^@@ / { head = 0 }
       head && prev ~ /^--- / && /^\+\+\+ (b\/|\/dev\/null)/ { f = ($0 ~ /^\+\+\+ b\//) ? substr($0, 7) : "/dev/null"; prev = $0; next }
       !head && /^\+/ { print c "\t" f "\t" substr($0, 2) }
       { prev = $0 }' > "$WORK/added"

# env_value <nom> : valeur dans .env, sans le « \r » d'une fin de ligne Windows
# ni les guillemets qui l'entourent éventuellement (comme les lit Bun).
env_value() {
  local v
  v=$(grep "^$1=" .env | tail -n 1 | cut -d= -f2- || true)
  v=${v%$'\r'}
  if [[ $v =~ ^\"(.*)\"$ || $v =~ ^\'(.*)\'$ ]]; then v=${BASH_REMATCH[1]}; fi
  printf '%s' "$v"
}

# Fichiers suivis lus aujourd'hui, sauf captures.txt : il est en cours d'écriture
# par ce script (sa sortie). Ses versions commitées restent fouillées (blobs).
OWN_OUTPUT=':!preuves/bloc2/etape-9/captures.txt'

# count_value <fichier contenant la valeur> : « versions messages fichiers_suivis »
count_value() {
  local versions messages tracked
  versions=$({ grep -a -l -F -f "$1" -r "$WORK/blobs" || true; } | wc -l | tr -d ' ')
  messages=$(grep -c -F -f "$1" "$WORK/messages" || true)
  tracked=$({ git grep -l -F -f "$1" -- "$OWN_OUTPUT" || true; } | wc -l | tr -d ' ')
  echo "$versions $messages $tracked"
}

echo "# Bloc 2, étape 9 : aucun secret dans le code ni dans l'historique Git"
echo "historique fouillé : $(git rev-list --all | wc -l | tr -d ' ') commits de toutes les branches et étiquettes,"
echo "$(wc -l < "$WORK/blob-ids" | tr -d ' ') versions de fichiers, $(wc -l < "$WORK/added" | tr -d ' ') lignes ajoutées"

echo; echo "### A. Le fichier de secrets est ignoré par Git"
echo '$ git check-ignore -v .env'
git check-ignore -v .env
echo "fichiers suivis nommés .env, aujourd'hui : $(git ls-files | grep -c -E '(^|/)\.env$' || true)"
echo "commits qui ont contenu .env, toutes branches : $(git log --all --oneline -- .env | wc -l | tr -d ' ')"
echo "fichiers .env* suivis : $(git ls-files | grep -E '(^|/)\.env' | tr '\n' ' ')"

echo; echo "### B. Le modèle .env.example : les clés, sans valeur pour les secrets"
echo '$ grep -E "^(DB_PASSWORD|DATABASE_URL|TEST_DATABASE_URL|DEMO_PASSWORD|JWT_SECRET)=" .env.example'
grep -E '^(DB_PASSWORD|DATABASE_URL|TEST_DATABASE_URL|DEMO_PASSWORD|JWT_SECRET)=' .env.example

echo; echo "### C. La clé de signature"
jwt=$(env_value JWT_SECRET)
hex=non; [[ $jwt =~ ^[0-9a-f]+$ ]] && hex=oui
echo "JWT_SECRET : ${#jwt} caractères (32 au moins, sinon l'API refuse de démarrer), hexadécimal : $hex"
unset jwt

echo; echo "### D. Les secrets actuels de .env, cherchés dans tout l'historique (valeurs jamais affichées)"
printf '%-14s %-9s %-21s %-19s %s\n' variable longueur "versions de fichiers" "messages de commit" "fichiers suivis aujourd'hui"
: > "$WORK/mask"
db_is_old=non
for name in "${SECRETS[@]}"; do
  value=$(env_value "$name")
  if [ -z "$value" ]; then printf '%-14s absent de .env\n' "$name"; continue; fi
  printf '%s\n' "$value" > "$WORK/value"
  if [ "$name" = DB_PASSWORD ] && [ "$value" = "$OLD_DB_PASSWORD" ]; then
    db_is_old=oui
  else
    # Valeur encore secrète : toute ligne qui la contiendrait sera masquée en E.
    printf '%s\n' "$value" >> "$WORK/mask"
  fi
  read -r versions messages tracked <<<"$(count_value "$WORK/value")"
  printf '%-14s %-9s %-21s %-19s %s\n' "$name" "${#value}" "$versions" "$messages" "$tracked"
done
unset value
echo "attendu : 0 partout"
if [ "$db_is_old" = oui ]; then
  echo "DB_PASSWORD : TROUVÉ. Sur ce poste, c'est encore l'ancien mot de passe public $OLD_DB_PASSWORD (section F) :"
  echo "              la rotation de DECISIONS.md D36 n'est pas encore faite. Rejouer cette preuve après la rotation."
fi
printf '%s\n' ci_only_not_a_secret > "$WORK/value"
read -r versions messages tracked <<<"$(count_value "$WORK/value")"
echo "témoin 1, une valeur connue du dépôt (ci_only_not_a_secret) : $versions versions, $messages messages, $tracked fichiers suivis"
echo "          -> la même recherche trouve ce qui existe"
printf '%s\n' "\${DB_PASSWORD:-$OLD_DB_PASSWORD}" > "$WORK/value"
read -r versions messages tracked <<<"$(count_value "$WORK/value")"
echo "témoin 2, l'ancien défaut de docker-compose.yml (\${DB_PASSWORD:-$OLD_DB_PASSWORD}) : $versions versions de fichiers,"
echo "          dans docker-compose.yml aujourd'hui : $(grep -c -F -f "$WORK/value" docker-compose.yml || true)"
echo "          -> la recherche lit aussi les anciennes versions des fichiers, pas seulement l'état actuel"

echo; echo "### E. Motifs de secret dans toutes les lignes ajoutées de l'historique"
# Une ligne suspecte : clé de secret suivie d'une valeur (KEY=valeur, KEY: valeur,
# KEY = "valeur"), défaut de secret dans un ${VAR:-…}, littéral secret/password,
# clé privée, URL avec mot de passe, format de jeton connu (GitHub, AWS, OpenAI,
# Slack), jeton JWT, valeur de repli écrite en dur après une variable de secret
# (process.env.JWT_SECRET ?? "…"). Les sorties de cette étape (etape-9/) sont
# exclues : elles recopient les résultats de la recherche elle-même.
KEY='[A-Z0-9_]*(SECRET|PASSWORD|PASSWD|TOKEN|API_KEY|PRIVATE_KEY)[A-Z0-9_]*'
VAL="([\"'][^\"']{6,}[\"']|[A-Za-z0-9_+.@!#%&-]{6,})"
PATTERNS=(
  "(^|[^A-Za-z0-9_])$KEY(=|: +)$VAL"
  "(^|[^A-Za-z0-9_])$KEY[[:space:]]*=[[:space:]]*[\"'][^\"']{6,}[\"']"
  "\\\$\\{$KEY:-"
  "(secret|password|passwd)[\"']?[[:space:]]*[:=][[:space:]]*[\"'\`][^\"'\`]{8,}[\"'\`]"
  '-----BEGIN [A-Z ]*PRIVATE KEY'
  '[a-z][a-z0-9+.-]*://[^/[:space:]:@]+:[^/[:space:]@]+@'
  '(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9_-]{20,}|xox[abprs]-[A-Za-z0-9-]{10,})'
  'eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.'
  "$KEY[[:space:]]*([?][?]|[|][|])[[:space:]]*[\"'\`][^\"'\`]+[\"'\`]"
)
printf '%s\n' "${PATTERNS[@]}" > "$WORK/patterns"

# Une ligne qui lit une variable d'environnement (process.env.X) n'est pas une
# valeur : écartée, SAUF si elle porte un repli littéral (?? "…", || "…", :-…),
# qui serait un secret écrit en dur.
FALLBACK="([?][?]|[|][|])[[:space:]]*[\"'\`][^\"'\`]+[\"'\`]|:-[^}]"
drop_env_reads() { awk -v fb="$FALLBACK" 'index($0, "process.env") == 0 || $0 ~ fb'; }

# Lignes distinctes (fichier + contenu), avec le commit le plus ancien qui l'a ajoutée.
awk -F'\t' '$2 !~ /^preuves\/bloc2\/etape-9\//' "$WORK/added" |
  { grep -E -f "$WORK/patterns" || true; } |
  drop_env_reads |
  awk -F'\t' '{ k = $2 "\t" $3; if (!(k in first)) order[++n] = k; first[k] = $1 }
              END { for (i = 1; i <= n; i++) print first[order[i]] "\t" order[i] }' > "$WORK/hits"
masked=0
if [ -s "$WORK/mask" ]; then
  masked=$(grep -c -F -f "$WORK/mask" "$WORK/hits" || true)
  { grep -v -F -f "$WORK/mask" "$WORK/hits" || true; } > "$WORK/shown"
else
  cp "$WORK/hits" "$WORK/shown"
fi

# explain <fichier> <ligne> : pourquoi ce résultat n'est pas un secret en service.
explain() {
  case "$2" in
    *"$OLD_DB_PASSWORD"*) echo "1|ancien mot de passe de développement de la base : public, retiré du code ; changé par la rotation de D36 (voir la dernière ligne)"; return ;;
    *ci_only_not_a_secret*) echo "2|base PostgreSQL jetable de la CI : valeur non secrète assumée (D35)"; return ;;
    *cle-de-test-uniquement*) echo "3|clé des tests, pour une base *_test : l'API réelle prend la sienne dans .env (D35)"; return ;;
    *eyJ*) echo "4|jeton JWT d'une capture : 15 minutes de vie, expiré (D35)"; return ;;
    *secret-en-dur*|*fabrique-pour-le-temoin*) echo "7|valeur inventée pour le témoin de cette preuve, citée dans D36 : elle ne protège rien"; return ;;
  esac
  case "$1" in
    apps/api/test/*) echo "5|donnée d'un test (compte jetable d'une base *_test)" ;;
    preuves/*) echo "6|mot de passe jetable d'un compte de preuve (D16 : jamais DEMO_PASSWORD dans une capture)" ;;
    *) echo "9|NON EXPLIQUÉ : à examiner" ;;
  esac
}
while IFS=$'\t' read -r commit file line; do
  IFS='|' read -r rank why <<<"$(explain "$file" "$line")"
  printf '%s\t%s\t%s %s : %.100s\n' "$rank" "$why" "$commit" "$file" "$(sed -E 's/^[[:space:]]+//' <<<"$line")"
done < "$WORK/shown" | sort -s -t$'\t' -k1,1 > "$WORK/explained"

# Regroupés par explication, avec le nombre de lignes de chaque groupe.
awk -F'\t' 'NR == FNR { n[$2]++; next }
            $2 != cur { printf "\n-> %s (%d)\n", $2, n[$2]; cur = $2 }
            { print "   " $3 }' "$WORK/explained" "$WORK/explained"
echo
echo "lignes distinctes trouvées : $(wc -l < "$WORK/hits" | tr -d ' ')"
echo "non expliquées : $(grep -c 'NON EXPLIQUÉ' "$WORK/explained" || true) (attendu : 0)"
echo "masquées parce qu'elles contiennent un secret actuel de .env : $masked (attendu : 0)"

# Témoin des motifs : chaque motif, seul, contre une ligne fabriquée pour lui
# (ces valeurs n'existent nulle part), à travers le même filtre que l'historique.
echo "témoin des motifs, chacun seul contre sa ligne fabriquée :"
WITNESS=(
  'API_TOKEN=fabrique-pour-le-temoin'
  'const DB_PASSWORD = "fabrique-pour-le-temoin"'
  'image: ${JWT_SECRET:-fabrique}'
  'secret: "fabrique-pour-le-temoin"'
  '-----BEGIN RSA PRIVATE KEY-----'
  'postgres://u:fabrique@h/db'
  'ghp_FABRIQUEpourleTEMOINfabriquePOURleTEMOIN00'
  'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZW1vaW4ifQ.signature'
  'const key = process.env.JWT_SECRET ?? "secret-en-dur";'
)
for i in "${!PATTERNS[@]}"; do
  found=$(printf '%s\n' "${WITNESS[$i]}" | drop_env_reads | { grep -c -E -e "${PATTERNS[$i]}" || true; })
  verdict="NON DÉTECTÉE"; [ "$found" = 1 ] && verdict=détectée
  printf '   motif %d, %-55s : %s\n' "$((i + 1))" "${WITNESS[$i]}" "$verdict"
done
# Témoin inverse : une simple lecture de variable, sans repli, est bien écartée.
plain='DB_PASSWORD: process.env.DB_PASSWORD'
kept=$(printf '%s\n' "$plain" | { grep -E -f "$WORK/patterns" || true; } | drop_env_reads | wc -l | tr -d ' ')
echo "témoin inverse, « $plain » (reconnue par le motif 1, sans repli) : $kept ligne gardée (attendu : 0)"

echo; echo "### F. L'ancien mot de passe $OLD_DB_PASSWORD"
printf '%s\n' "$OLD_DB_PASSWORD" > "$WORK/value"
read -r versions messages tracked <<<"$(count_value "$WORK/value")"
echo "versions de fichiers qui le contiennent : $versions, messages de commit : $messages"
echo "commits qui l'ont écrit dans un fichier, et où :"
awk -F'\t' -v old="$OLD_DB_PASSWORD" 'index($3, old) && $2 !~ /^(DECISIONS\.md|preuves\/bloc2\/etape-9\/)/ { print "   " $1 " " $2 }' "$WORK/added" | sort -u
echo "fichiers suivis qui le contiennent aujourd'hui :"
git grep -c -F "$OLD_DB_PASSWORD" -- "$OWN_OUTPUT" | sed 's/^/   /'
echo "   (DECISIONS.md l'explique, et cette preuve le cherche : aucun ne l'utilise comme valeur)"
echo "attendu : trouvé. Il est public pour toujours, d'où le changement de valeur (D36) plutôt que la réécriture de l'historique."
echo "valeur par défaut dans docker-compose.yml aujourd'hui : $(grep -c -F "$OLD_DB_PASSWORD" docker-compose.yml || true)"
echo "DB_PASSWORD de .env sur ce poste est encore $OLD_DB_PASSWORD : $db_is_old"
