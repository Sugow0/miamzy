// Émet un jeton partenaire en lecture seule (bloc 2, étape 10, D37).
//
//   bun run partner:issue "<nom>" <restaurantId>
//
// Script d'administration LOCAL : il faut déjà avoir accès à la machine, au .env
// (JWT_SECRET) et à la base. Aucune route de l'API n'émet de jeton partenaire.
// Le jeton est écrit UNE seule fois, seul sur la sortie standard (pour pouvoir le
// capturer avec `$(…)`) ; il n'est stocké nulle part. Les messages vont sur la
// sortie d'erreur.

import { SQL } from "bun";
import { PARTNER_TTL_SECONDS } from "../src/auth";
import { issuePartner } from "../src/partners";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function fail(message: string, code = 1): never {
  console.error(message);
  process.exit(code);
}

const [name, restaurantId] = process.argv.slice(2);
if (!name || !restaurantId) {
  fail('usage : bun run partner:issue "<nom>" <restaurantId>', 2);
}
// Mêmes bornes que la contrainte de la table : une erreur lisible plutôt qu'un refus SQL.
// Longueur comptée en caractères (comme `char_length`), pas en unités UTF-16.
const length = [...name.trim()].length;
if (length === 0 || length > 100) {
  fail("Le nom doit faire de 1 à 100 caractères visibles.", 2);
}
if (!UUID.test(restaurantId)) {
  fail("restaurantId doit être un UUID.", 2);
}

const url = process.env.DATABASE_URL;
const secret = process.env.JWT_SECRET;
if (!url || !secret) fail("DATABASE_URL ou JWT_SECRET manquant (voir .env).");

const sql = new SQL(url);
try {
  const issued = await issuePartner(sql, name.trim(), restaurantId, secret);
  if (!issued) fail(`Aucun restaurant ne porte l'identifiant ${restaurantId}.`);
  console.error(
    `Partenaire ${issued.partnerId} créé pour le restaurant ${restaurantId}. ` +
      `Jeton valable ${PARTNER_TTL_SECONDS / 86400} jours, affiché une seule fois ; ` +
      `retrait : bun run partner:revoke ${issued.partnerId}`,
  );
  console.log(issued.token);
} finally {
  await sql.close();
}
