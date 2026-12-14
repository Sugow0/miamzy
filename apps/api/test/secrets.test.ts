import { describe, expect, test } from "bun:test";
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
