import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
  createFailureCounter,
  type LoginGuardConfig,
} from "../src/login-guard";
import { truncateIp } from "../src/rate-limit";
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
    // IP tronquée au réseau /24 : l'adresse complète est une donnée personnelle.
    expect(lines[0]).toContain("réseau=198.51.100.0/24");
    for (const line of lines) expect(line).not.toContain("198.51.100.7");
    expect(lines[4]).toContain("échecs compte=5/5 -> compte bloqué,");
    for (const line of lines) {
      expect(line).not.toContain("secret-tente");
      expect(line).not.toContain(EMAIL);
    }
  });
});

describe("échecs comptés aussi par adresse IP (bloc 2, étape 6)", () => {
  // Pulvérisation : un mot de passe courant essayé sur beaucoup de comptes,
  // moins de 5 fois chacun. Le compteur par compte ne voit rien.
  test("20 échecs depuis une IP sur 20 comptes différents : le 21e appel est bloqué, même sur le bon compte", async () => {
    for (let i = 1; i <= 20; i++) {
      const res = await login("motdepasse123", `cible${i}@example.test`);
      expect(res.status).toBe(401);
    }
    const blocked = await login(PASSWORD);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe("LOGIN_LOCKED");
    expect(blocked.headers.get("retry-after")).toBe("900");
  });

  test("une autre IP n'est pas touchée par le blocage de la première", async () => {
    for (let i = 1; i <= 20; i++)
      await login("motdepasse123", `cible${i}@example.test`);
    const other = await login(PASSWORD, EMAIL, "203.0.113.50");
    expect(other.status).toBe(201);
  });

  test("le blocage du compte tient même si chaque essai vient d'une IP différente", async () => {
    for (let i = 1; i <= 5; i++) {
      await login(`essai ${i}`, EMAIL, `203.0.113.${i}`);
    }
    const res = await login(PASSWORD, EMAIL, "203.0.113.99");
    expect(res.status).toBe(429);
  });

  test("se connecter à son propre compte ne remet pas le compteur de l'IP à zéro", async () => {
    for (let i = 1; i <= 19; i++)
      await login("motdepasse123", `cible${i}@example.test`);
    expect((await login(PASSWORD)).status).toBe(201);
    await login("motdepasse123", "cible20@example.test");
    expect((await login(PASSWORD)).status).toBe(429);
  });
});

describe("la limite du TP 1 ne suffit pas pour la connexion (bloc 2, étape 6)", () => {
  test("avec la limite globale par défaut (60 en rafale, 1/s), 60 essais passent : le blocage du compte arrête dès le 6e", async () => {
    // Mêmes réglages que la production (D10), même horloge que le garde.
    call = client(
      makeApp({ capacity: 60, refillPerSec: 1, now: () => clock }, undefined, {
        now: () => clock,
      }),
    );
    const codes: string[] = [];
    for (let i = 1; i <= 61; i++) {
      const res = await login(`essai numéro ${i}`);
      codes.push(res.status === 401 ? "401" : res.body.error.code);
    }
    // Les 5 premiers essais sont vraiment vérifiés, puis le compte est bloqué.
    expect(codes.slice(0, 5)).toEqual(Array(5).fill("401"));
    expect(codes.slice(5, 60)).toEqual(Array(55).fill("LOGIN_LOCKED"));
    // La limite globale, elle, ne se déclenche qu'au 61e appel : seule, elle
    // aurait laissé vérifier 60 mots de passe en rafale, puis 1 par seconde.
    expect(codes[60]).toBe("RATE_LIMITED");
  });
});

describe("contournements relevés par la revue de la PR #19", () => {
  test("20 essais en parallèle sur un compte : 5 vérifiés (401), 15 refusés (429)", async () => {
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) => login(`essai parallèle ${i}`)),
    );
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 401)).toHaveLength(5);
    expect(statuses.filter((s) => s === 429)).toHaveLength(15);
  });

  test("X-Forwarded-For forgé : seule la dernière entrée (ajoutée par le proxy) compte", async () => {
    // L'attaquant invente une IP à chaque essai ; le proxy ajoute la vraie à la fin.
    for (let i = 1; i <= 20; i++) {
      await login(
        "motdepasse123",
        `cible${i}@example.test`,
        `10.0.0.${i}, 203.0.113.9`,
      );
    }
    const blocked = await login(PASSWORD, EMAIL, "10.0.0.99, 203.0.113.9");
    expect(blocked.status).toBe(429);
  });

  test("du texte à la place d'une IP n'entre ni dans les compteurs ni dans le journal", async () => {
    const forged = "1.2.3.4 échecs compte=0/5 [connexion] faux";
    await login("mauvais", EMAIL, forged);
    const line = warn.mock.calls.map((a: unknown[]) => a.join(" ")).join("\n");
    expect(line).not.toContain("[connexion] faux");
    expect(line).toContain("réseau=inconnue");
  });

  test("un blocage plus long que la fenêtre n'est pas levé par un échec tardif", () => {
    let t = 0;
    const counter = createFailureCounter({
      max: 5,
      windowMs: 15 * MINUTE,
      lockMs: 30 * MINUTE,
      maxKeys: 10,
      now: () => t,
    });
    for (let i = 0; i < 5; i++) counter.fail("nina");
    t += 16 * MINUTE;
    counter.fail("nina");
    expect(counter.lockedFor("nina")).toBe(14 * 60);
  });

  test("les IP sont tronquées au réseau pour le journal", () => {
    expect(truncateIp("198.51.100.7")).toBe("198.51.100.0/24");
    expect(truncateIp("2001:db8:abcd:12::1")).toBe("2001:db8:abcd::/48");
    expect(truncateIp("::1")).toBe("0:0:0::/48");
    expect(truncateIp("unknown")).toBe("inconnue");
  });
});
