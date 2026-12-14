// Enregistre une application tierce pour l'écran d'autorisation (bloc 2, étape 12, D41).
//
//   bun run oauth:register "<nom>" <redirect_uri>
//
// Script d'administration LOCAL, comme partner:issue (D37) : il faut déjà avoir
// accès à la machine, au .env et à la base. Aucune route de l'API n'enregistre
// d'application. Le secret est écrit UNE seule fois sur la sortie standard, avec
// l'identifiant (`client_id=…`, `client_secret=…`, une ligne chacun) ; il n'est
// gardé que haché. Les messages vont sur la sortie d'erreur.

import { SQL } from "bun";
import { redirectUriProblem, registerClient } from "../src/oauth";

function fail(message: string, code = 1): never {
  console.error(message);
  process.exit(code);
}

const [name, redirectUri] = process.argv.slice(2);
if (!name || !redirectUri) {
  fail('usage : bun run oauth:register "<nom>" <redirect_uri>', 2);
}
// Mêmes bornes que la contrainte de la table : une erreur lisible plutôt qu'un refus SQL.
const length = [...name.trim()].length;
if (length === 0 || length > 100) {
  fail("Le nom doit faire de 1 à 100 caractères visibles.", 2);
}
const problem = redirectUriProblem(redirectUri);
if (problem) fail(`Adresse de retour refusée : ${problem}.`, 2);

const url = process.env.DATABASE_URL;
if (!url) fail("DATABASE_URL manquant (voir .env).");

const sql = new SQL(url);
try {
  const { clientId, clientSecret } = await registerClient(
    sql,
    name.trim(),
    redirectUri,
  );
  console.error(
    `Application « ${name.trim()} » enregistrée, adresse de retour ${redirectUri}. ` +
      "Le secret est affiché une seule fois : il n'est gardé que haché.",
  );
  console.log(`client_id=${clientId}`);
  console.log(`client_secret=${clientSecret}`);
} finally {
  await sql.close();
}
