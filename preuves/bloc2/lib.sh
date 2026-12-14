# Fonctions communes aux preuves du bloc 2 (à sourcer après preuves/lib.sh).
# Les comptes de démo se connectent avec DEMO_PASSWORD, lu dans .env et JAMAIS affiché :
# aucune capture ne montre ce mot de passe. Les captures qui montrent une connexion
# utilisent un compte de preuve créé à la volée, au mot de passe jetable.
ENV_FILE="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/.env"
# `|| true` : une preuve qui n'utilise pas ce mot de passe tourne aussi sans lui.
DEMO_PASSWORD=$(grep '^DEMO_PASSWORD=' "$ENV_FILE" 2>/dev/null | cut -d= -f2- || true)

# token_for <email> [<mot de passe>] : jeton d'accès, sans rien afficher.
token_for() {
  curl -s -X POST "$API/v1/tokens" -H "$J" \
    -d "{\"email\":\"$1\",\"password\":\"${2:-$DEMO_PASSWORD}\"}" | jq -r .accessToken
}

# sign_up <email> <mot de passe> : crée un compte client de preuve, sans rien afficher.
sign_up() {
  curl -s -o /dev/null -X POST "$API/v1/users" -H "$J" \
    -d "{\"email\":\"$1\",\"password\":\"$2\",\"firstName\":\"Preuve\",\"phone\":\"+33600000999\"}"
}
