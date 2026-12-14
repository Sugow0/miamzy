// Désactive une application tierce (bloc 2, étape 12, revue de la PR #27, D42).
//
//   bun run oauth:revoke <client_id>
//
// Pose `revoked_at` sur sa ligne : sa page d'autorisation affiche l'erreur 400
// sans redirection, l'échange de code répond 400 INVALID_CLIENT, et TOUS ses
// jetons délégués sont refusés (401 TOKEN_REVOKED) dès la requête suivante. Les
// autres applications et les comptes ne changent pas. Script d'administration
// LOCAL, comme oauth:register et partner:revoke.

import { SQL } from "bun";
import { revokeClient } from "../src/oauth";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function fail(message: string, code = 1): never {
  console.error(message);
  process.exit(code);
}

const [clientId] = process.argv.slice(2);
if (!clientId || !UUID.test(clientId)) {
  fail("usage : bun run oauth:revoke <client_id> (un UUID)", 2);
}

const url = process.env.DATABASE_URL;
if (!url) fail("DATABASE_URL manquant (voir .env).");

const sql = new SQL(url);
try {
  const result = await revokeClient(sql, clientId);
  if (result === "unknown")
    fail(`Aucune application ne porte l'id ${clientId}.`);
  console.log(
    result === "revoked"
      ? `Application ${clientId} désactivée : sa page, son échange de code et ses jetons sont refusés dès la requête suivante.`
      : `Application ${clientId} déjà désactivée : rien n'a changé.`,
  );
} finally {
  await sql.close();
}
