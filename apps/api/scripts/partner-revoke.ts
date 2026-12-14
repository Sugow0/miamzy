// Retire l'accès d'un partenaire (bloc 2, étape 10, D39).
//
//   bun run partner:revoke <partnerId>
//
// Pose `revoked_at` sur sa ligne : son jeton est refusé (401 TOKEN_REVOKED) dès
// la requête suivante. La clé de signature, les autres partenaires et les comptes
// ne changent pas. Script d'administration LOCAL, comme partner:issue.

import { SQL } from "bun";
import { revokePartner } from "../src/partners";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function fail(message: string, code = 1): never {
  console.error(message);
  process.exit(code);
}

const [partnerId] = process.argv.slice(2);
if (!partnerId || !UUID.test(partnerId)) {
  fail("usage : bun run partner:revoke <partnerId> (un UUID)", 2);
}

const url = process.env.DATABASE_URL;
if (!url) fail("DATABASE_URL manquant (voir .env).");

const sql = new SQL(url);
try {
  const result = await revokePartner(sql, partnerId);
  if (result === "unknown")
    fail(`Aucun partenaire ne porte l'id ${partnerId}.`);
  console.log(
    result === "revoked"
      ? `Partenaire ${partnerId} révoqué : son jeton est refusé dès la requête suivante.`
      : `Partenaire ${partnerId} déjà révoqué : rien n'a changé.`,
  );
} finally {
  await sql.close();
}
