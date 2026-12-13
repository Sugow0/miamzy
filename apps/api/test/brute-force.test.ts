import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { LoginGuardConfig } from "../src/login-guard";
import { type Call, client, makeApp, resetDb } from "./helpers";

// Étape 6 du bloc 2 : rejouer l'incident 2, des mots de passe essayés en série.

const PASSWORD = "le bon mot de passe de Nina";
const EMAIL = "nina@example.test";
const MINUTE = 60 * 1000;

let clock: number;
let call: Call;
let warn: ReturnType<typeof spyOn>;

/** Une application neuve (compteurs vides) dont le test avance l'horloge. */
function freshApp(loginGuard: Partial<LoginGuardConfig> = {}) {
  return client(makeApp({}, undefined, { now: () => clock, ...loginGuard }));
}

const login = (password: string, email = EMAIL, ip = "198.51.100.7") =>
  call("/v1/tokens", { token: null, ip, json: { email, password } });

beforeEach(async () => {
  await resetDb();
  clock = Date.parse("2026-12-13T20:00:00Z");
  call = freshApp();
  await call("/v1/users", {
    token: null,
    json: {
      email: EMAIL,
      password: PASSWORD,
      firstName: "Nina",
      phone: "+33600000001",
    },
  });
  // Les échecs sont journalisés : on capture les lignes au lieu de les afficher.
  warn = spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => warn.mockRestore());

describe("blocage d'un compte après 5 échecs (bloc 2, étape 6)", () => {
  test("5 échecs : 401 ; le 6e appel : 429 avec Retry-After de 900 s", async () => {
    for (let i = 1; i <= 5; i++) {
      const res = await login(`mauvais essai numéro ${i}`);
      expect(res.status).toBe(401);
    }
    const sixth = await login("mauvais essai numéro 6");
    expect(sixth.status).toBe(429);
    expect(sixth.body.error.code).toBe("LOGIN_LOCKED");
    expect(sixth.headers.get("retry-after")).toBe("900");
  });

  test("pendant le blocage, même le bon mot de passe est refusé", async () => {
    for (let i = 1; i <= 5; i++) await login(`mauvais essai numéro ${i}`);
    clock += 10 * MINUTE;
    const res = await login(PASSWORD);
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("300");
    expect(res.body.accessToken).toBeUndefined();
  });

  test("15 minutes après, le bon mot de passe passe de nouveau", async () => {
    for (let i = 1; i <= 5; i++) await login(`mauvais essai numéro ${i}`);
    clock += 15 * MINUTE;
    const res = await login(PASSWORD);
    expect(res.status).toBe(201);
  });

  test("une connexion réussie remet le compteur à zéro", async () => {
    for (let i = 1; i <= 4; i++) await login(`mauvais essai numéro ${i}`);
    expect((await login(PASSWORD)).status).toBe(201);
    for (let i = 1; i <= 4; i++) {
      expect((await login(`autre essai ${i}`)).status).toBe(401);
    }
  });

  test("des échecs étalés sur plus de 15 minutes ne bloquent pas", async () => {
    for (let i = 1; i <= 4; i++) await login(`mauvais essai numéro ${i}`);
    clock += 16 * MINUTE;
    expect((await login("cinquième essai, hors fenêtre")).status).toBe(401);
    expect((await login(PASSWORD)).status).toBe(201);
  });

  test("un e-mail inconnu se bloque pareil : le blocage ne révèle pas qu'un compte existe", async () => {
    for (let i = 1; i <= 5; i++)
      await login(`essai ${i}`, "personne@example.test");
    const res = await login("essai 6", "personne@example.test");
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe("LOGIN_LOCKED");
  });

  test("les échecs sont journalisés, sans le mot de passe ni l'e-mail tapés", async () => {
    for (let i = 1; i <= 5; i++) await login(`secret-tente-${i}`);
    const lines = warn.mock.calls.map((args: unknown[]) => args.join(" "));
    expect(lines).toHaveLength(5);
    expect(lines[0]).toContain("[connexion] échec");
    expect(lines[0]).toContain("ip=198.51.100.7");
    expect(lines[4]).toContain("échecs=5/5 -> compte bloqué");
    for (const line of lines) {
      expect(line).not.toContain("secret-tente");
      expect(line).not.toContain(EMAIL);
    }
  });
});
