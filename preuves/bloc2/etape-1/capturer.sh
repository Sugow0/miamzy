#!/usr/bin/env bash
# Bloc 2, étape 1 : des comptes et des rôles.
#   bash preuves/bloc2/etape-1/capturer.sh > preuves/bloc2/etape-1/captures.txt
set -euo pipefail
cd "$(dirname "$0")/../.."; source ./lib.sh
PSQL="docker exec miamzy-db-1 psql -U miamzy -d miamzy"
EMAIL="preuve-$(date +%s)@example.test"
PASSWORD="mot de passe de la preuve 1"

echo "# Bloc 2, étape 1 : comptes et rôles"

show "A. Inscription : 201, seul le profil public est renvoyé" -X POST "$API/v1/users" -H "$J" \
  -d "{\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\",\"firstName\":\"Preuve\",\"phone\":\"+33600000999\"}"

show "B. Inscription en envoyant role admin : 422, aucun compte créé" -X POST "$API/v1/users" -H "$J" \
  -d "{\"email\":\"admin-$EMAIL\",\"password\":\"$PASSWORD\",\"firstName\":\"Pirate\",\"phone\":\"+33600000998\",\"role\":\"admin\"}"

echo; echo "### C. Table des utilisateurs : comptes de démo et compte créé en A"
$PSQL -c "SELECT email, role, left(password_hash, 45) || '…' AS password_hash
          FROM users WHERE email LIKE '%miamzy.test' OR email IN ('$EMAIL', 'admin-$EMAIL')
          ORDER BY role, email"

echo "### D. Répartition des rôles"
$PSQL -c "SELECT role, count(*) AS comptes FROM users GROUP BY role ORDER BY role"

echo "### E. Aucun mot de passe lisible"
$PSQL -At -c "SELECT 'comptes dont le hash contient le mot de passe de A : ' || count(*) FROM users WHERE password_hash LIKE '%$PASSWORD%'"
$PSQL -At -c "SELECT 'comptes avec un vrai hash Argon2id : ' || count(*) FROM users WHERE password_hash LIKE '\$argon2id\$%'"
$PSQL -At -c "SELECT 'comptes au hash factice (connexion impossible) : ' || count(*) FROM users WHERE password_hash NOT LIKE '\$argon2id\$%'"
RESP=$(curl -s -X POST "$API/v1/users" -H "$J" \
  -d "{\"email\":\"bis-$EMAIL\",\"password\":\"$PASSWORD\",\"firstName\":\"Bis\",\"phone\":\"+33600000997\"}")
echo "nouvelle inscription, clés de la réponse : $(jq -r 'keys | join(", ")' <<<"$RESP")"
echo "occurrences du mot de passe dans cette réponse : $(grep -o -F "$PASSWORD" <<<"$RESP" | wc -l | tr -d ' ')"
echo "témoin positif, occurrences du prénom envoyé : $(grep -o -F "Bis" <<<"$RESP" | wc -l | tr -d ' ')"
