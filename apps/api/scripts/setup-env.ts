// Crée le .env d'un nouveau poste à partir de .env.example, avec ses propres
// secrets, tirés au hasard (bloc 2, étape 9, DECISIONS.md D36). Rien n'est
// partagé entre les membres du groupe : chacun a sa base, sa clé, ses comptes.
//
//   bun run setup:env                                  (depuis la racine du dépôt)
//   bun run setup:env --db-password-from <autre .env>  (le serveur PostgreSQL existe déjà)
//
// La seconde forme sert à un nouveau worktree ou clone sur un poste dont la base
// tourne déjà : son mot de passe est fixé depuis la création du volume, un
// DB_PASSWORD tiré au hasard ne serait pas accepté. On reprend donc celui d'un
// .env existant (sans l'afficher) ; les autres secrets restent tirés au hasard.
// Un chemin relatif part de la racine du dépôt.
//
// Ne remplace JAMAIS un .env existant : ses secrets seraient perdus, et la base
// déjà créée garderait l'ancien mot de passe.

import { randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

/** Secrets à générer et leur taille en octets aléatoires (2 caractères hexadécimaux par octet). */
export const SECRET_BYTES = {
  DB_PASSWORD: 16, // 32 caractères
  DEMO_PASSWORD: 16, // 32 caractères (le seed exige 12 à 128)
  JWT_SECRET: 32, // 64 caractères (l'API exige 32 au moins)
};

/** Variables qui contiennent le mot de passe de la base, dans leur URL. */
export const DATABASE_URLS = ["DATABASE_URL", "TEST_DATABASE_URL"];

/** Fins de ligne Windows (CRLF) ramenées à LF : sinon « \r » finirait dans les valeurs. */
const toLines = (text: string) => text.replace(/\r\n/g, "\n").split("\n");

/**
 * Lit DB_PASSWORD dans le texte d'un .env existant. Les guillemets qui
 * l'entourent éventuellement sont retirés. Absent ou vide : erreur, qui ne
 * contient jamais la valeur.
 */
export function readDbPassword(envText: string): string {
  const line = toLines(envText).find((l) => l.startsWith("DB_PASSWORD="));
  const value = line
    ?.slice("DB_PASSWORD=".length)
    .replace(/^(["'])(.*)\1$/, "$2");
  if (!value) {
    throw new Error("Ce .env n'a pas de ligne DB_PASSWORD avec une valeur.");
  }
  return value;
}

/**
 * Remplit le modèle : chaque secret reçoit une valeur aléatoire, chaque URL de
 * base reçoit DB_PASSWORD. Commentaires et réglages sont recopiés tels quels.
 * Hexadécimal : aucun caractère à échapper dans une URL ni dans un shell.
 * `dbPassword` remplace le tirage de DB_PASSWORD (option --db-password-from).
 */
export function fillEnv(
  example: string,
  options: { dbPassword?: string } = {},
): string {
  const generated = new Map<string, string>();
  for (const [key, bytes] of Object.entries(SECRET_BYTES)) {
    generated.set(key, randomBytes(bytes).toString("hex"));
  }
  if (options.dbPassword !== undefined) {
    generated.set("DB_PASSWORD", options.dbPassword);
  }
  const dbPassword = generated.get("DB_PASSWORD") as string;

  const filled = new Set<string>();
  const lines = toLines(example).map((line) => {
    const key = /^([A-Z0-9_]+)=/.exec(line)?.[1];
    if (key === undefined) return line;
    const secret = generated.get(key);
    if (secret !== undefined) {
      filled.add(key);
      return `${key}=${secret}`;
    }
    if (DATABASE_URLS.includes(key)) {
      filled.add(key);
      const url = new URL(line.slice(key.length + 1));
      url.password = dbPassword;
      return `${key}=${url}`;
    }
    return line;
  });

  // Un modèle qui a perdu une clé donnerait un .env incomplet sans le dire.
  const missing = [...generated.keys(), ...DATABASE_URLS].filter(
    (key) => !filled.has(key),
  );
  if (missing.length > 0) {
    throw new Error(`.env.example ne déclare pas : ${missing.join(", ")}.`);
  }
  return lines.join("\n");
}

/**
 * Écrit <dossier>/.env depuis <dossier>/.env.example. Échoue (EEXIST) si .env
 * existe. `dbPasswordFrom` : chemin d'un .env dont on reprend DB_PASSWORD.
 */
export async function setupEnv(
  root: string,
  options: { dbPasswordFrom?: string } = {},
): Promise<void> {
  const example = await Bun.file(join(root, ".env.example")).text();
  const dbPassword =
    options.dbPasswordFrom === undefined
      ? undefined
      : readDbPassword(await Bun.file(options.dbPasswordFrom).text());
  // Option « wx » : créer seulement, échouer si le fichier existe. Le refus est
  // fait par le système au moment d'écrire, sans fenêtre entre « vérifier » et
  // « écrire ». Mode 0600 : lisible par son seul propriétaire.
  await writeFile(join(root, ".env"), fillEnv(example, { dbPassword }), {
    flag: "wx",
    mode: 0o600,
  });
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..", "..", "..");
  const args = process.argv.slice(2);
  let dbPasswordFrom: string | undefined;
  if (args.length === 2 && args[0] === "--db-password-from" && args[1]) {
    dbPasswordFrom = resolve(root, args[1]);
    if (!(await Bun.file(dbPasswordFrom).exists())) {
      console.error(`Refus : fichier introuvable : ${dbPasswordFrom}`);
      process.exit(1);
    }
  } else if (args.length > 0) {
    console.error(
      "usage : bun run setup:env [--db-password-from <chemin d'un .env existant>]",
    );
    process.exit(2);
  }
  try {
    await setupEnv(root, { dbPasswordFrom });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EEXIST") {
      console.error(
        "Refus : .env existe déjà, il n'est pas remplacé (ses secrets seraient perdus, et la base déjà créée garde son mot de passe). Voir DECISIONS.md D36 pour changer un secret.",
      );
    } else {
      console.error((err as Error).message);
    }
    process.exit(1);
  }
  console.log(
    dbPasswordFrom === undefined
      ? ".env créé. Générés au hasard : DB_PASSWORD (32 caractères), DEMO_PASSWORD (32), JWT_SECRET (64). Les valeurs ne sont pas affichées : elles sont dans .env, ignoré par Git."
      : `.env créé. DB_PASSWORD repris de ${dbPasswordFrom} ; générés au hasard : DEMO_PASSWORD (32 caractères), JWT_SECRET (64). Les valeurs ne sont pas affichées : elles sont dans .env, ignoré par Git.`,
  );
}
