import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DATABASE_URLS,
  fillEnv,
  SECRET_BYTES,
  setupEnv,
} from "../scripts/setup-env";
import { MIN_SECRET_LENGTH, parseJwtSecret } from "../src/auth";

// Démarre l'API (src/index.ts) avec un environnement choisi et attend qu'elle
// s'arrête. Le délai borne le test : une API qui démarrait quand même serait
// tuée au bout de 3 s, et le code de sortie ne vaudrait pas 1.
function startApi(jwtSecret: string | undefined) {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "",
    // Jamais contactée : l'API doit s'arrêter avant d'ouvrir une connexion.
    DATABASE_URL: "postgres://personne@localhost:1/aucune",
    PORT: "0",
  };
  if (jwtSecret !== undefined) env.JWT_SECRET = jwtSecret;
  const run = Bun.spawnSync([process.execPath, "src/index.ts"], {
    cwd: new URL("..", import.meta.url).pathname,
    env,
    timeout: 3000,
  });
  return { exitCode: run.exitCode, stderr: run.stderr.toString() };
}

describe("clé de signature (bloc 2, étape 9)", () => {
  test("une clé de 31 caractères : l'API refuse de démarrer", () => {
    const run = startApi("a".repeat(MIN_SECRET_LENGTH - 1));
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("JWT_SECRET trop courte");
  });

  test("sans clé : l'API refuse de démarrer", () => {
    const run = startApi(undefined);
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("JWT_SECRET manquant");
  });

  test("le message ne répète pas la clé refusée", () => {
    const run = startApi("courte-a-masquer");
    expect(run.exitCode).toBe(1);
    expect(run.stderr).not.toContain("courte-a-masquer");
  });

  test("lecture : vide et 31 caractères refusés, 32 acceptés (témoin)", () => {
    expect(() => parseJwtSecret("")).toThrow("JWT_SECRET manquant");
    expect(() => parseJwtSecret("x".repeat(31))).toThrow("trop courte");
    expect(parseJwtSecret("x".repeat(32))).toBe("x".repeat(32));
  });
});

const EXAMPLE_PATH = new URL("../../../.env.example", import.meta.url).pathname;
const SECRET_KEYS = Object.keys(SECRET_BYTES);

/** Lignes « CLÉ=valeur » d'un fichier .env, dans une table. */
const parseEnv = (text: string) =>
  new Map(
    text
      .split("\n")
      .filter((line) => /^[A-Z0-9_]+=/.test(line))
      .map((line) => {
        const i = line.indexOf("=");
        return [line.slice(0, i), line.slice(i + 1)] as const;
      }),
  );

describe("secrets du dépôt et bun run setup:env (bloc 2, étape 9)", () => {
  test("le modèle versionné n'a aucune valeur pour les secrets", async () => {
    const example = parseEnv(await readFile(EXAMPLE_PATH, "utf8"));
    for (const key of SECRET_KEYS) expect(example.get(key)).toBe("");
    for (const key of DATABASE_URLS) {
      expect(new URL(example.get(key) as string).password).toBe("");
    }
  });

  test("chaque secret est aléatoire, hexadécimal, à la bonne longueur ; les URL portent DB_PASSWORD", async () => {
    const example = await readFile(EXAMPLE_PATH, "utf8");
    const env = parseEnv(fillEnv(example));
    expect(env.get("JWT_SECRET")).toMatch(/^[0-9a-f]{64}$/);
    expect(env.get("DB_PASSWORD")).toMatch(/^[0-9a-f]{32}$/);
    expect(env.get("DEMO_PASSWORD")).toMatch(/^[0-9a-f]{32}$/);
    // La clé générée passe le contrôle de démarrage de l'API.
    expect(parseJwtSecret(env.get("JWT_SECRET"))).toHaveLength(64);
    for (const key of DATABASE_URLS) {
      const url = new URL(env.get(key) as string);
      expect(url.password).toBe(env.get("DB_PASSWORD") as string);
      expect(url.username).toBe("miamzy");
    }
    expect(new URL(env.get("TEST_DATABASE_URL") as string).pathname).toBe(
      "/miamzy_test",
    );
  });

  test("hors secrets, le .env recopie le modèle ligne à ligne (commentaires, réglages)", async () => {
    const example = await readFile(EXAMPLE_PATH, "utf8");
    const filled = fillEnv(example);
    const isFilled = (line: string) =>
      [...SECRET_KEYS, ...DATABASE_URLS].some((k) => line.startsWith(`${k}=`));
    expect(filled.split("\n").filter((l) => !isFilled(l))).toEqual(
      example.split("\n").filter((l) => !isFilled(l)),
    );
    expect(parseEnv(filled).get("PORT")).toBe("3000");
  });

  test("deux postes n'ont jamais les mêmes secrets", async () => {
    const example = await readFile(EXAMPLE_PATH, "utf8");
    const a = parseEnv(fillEnv(example));
    const b = parseEnv(fillEnv(example));
    for (const key of SECRET_KEYS) expect(a.get(key)).not.toBe(b.get(key));
  });

  test("un modèle sans JWT_SECRET est refusé, en nommant la clé manquante", () => {
    const example =
      "DB_PASSWORD=\nDEMO_PASSWORD=\nDATABASE_URL=postgres://miamzy:@localhost:5434/miamzy\nTEST_DATABASE_URL=postgres://miamzy:@localhost:5434/miamzy_test\n";
    expect(() => fillEnv(example)).toThrow("JWT_SECRET");
  });

  test("crée .env (lisible par son seul propriétaire) et refuse ensuite de l'écraser", async () => {
    const dir = await mkdtemp(join(tmpdir(), "miamzy-setup-env-"));
    await writeFile(
      join(dir, ".env.example"),
      await readFile(EXAMPLE_PATH, "utf8"),
    );
    await setupEnv(dir);
    const first = await readFile(join(dir, ".env"), "utf8");
    expect((await stat(join(dir, ".env"))).mode & 0o777).toBe(0o600);

    await expect(setupEnv(dir)).rejects.toMatchObject({ code: "EEXIST" });
    expect(await readFile(join(dir, ".env"), "utf8")).toBe(first);
    await rm(dir, { recursive: true });
  });
});
