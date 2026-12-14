// Bloc 2, étape 11 (D40) : chaque attaque du cours, rejouée telle qu'un attaquant
// l'enverrait. Un test vérifie un REFUS : le code d'erreur exact, et une base
// identique avant et après (dbFingerprint : toutes les tables, pas seulement la visée).
// Une règle par describe ; le détail de chaque règle est testé dans son propre fichier.

import { beforeEach, describe, expect, test } from "bun:test";
import { sign } from "hono/jwt";
import { createApp } from "../src/app";
import { parseJwtSecret } from "../src/auth";
import { issuePartner, revokePartner } from "../src/partners";
import {
  type Call,
  client,
  createOrder,
  dbFingerprint,
  makeApp,
  makeUser,
  makeWorld,
  resetDb,
  sql,
  TEST_AUTH,
  tokenFor,
  type World,
} from "./helpers";

const call = client();
let w: World;
const now = () => Math.floor(Date.now() / 1000);
const b64url = (value: object) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

/** Rejoue l'attaque et exige que la base n'ait pas bougé d'un octet. */
async function refused<T>(attack: () => Promise<T>): Promise<T> {
  const before = await dbFingerprint();
  const result = await attack();
  expect(await dbFingerprint()).toEqual(before);
  return result;
}

beforeEach(async () => {
  await resetDb();
  w = await makeWorld();
});

describe("témoin : l'empreinte voit une écriture", () => {
  test("une ligne de plus, dans n'importe quelle table, change l'empreinte", async () => {
    const before = await dbFingerprint();
    expect(Object.keys(before)).toContain("users");
    expect(Object.keys(before)).toContain("partners");
    await sql`INSERT INTO restaurants (name) VALUES ('Témoin')`;
    expect(await dbFingerprint()).not.toEqual(before);
  });
});

describe("règle 1 : l'identité se vérifie, le rôle ne se choisit pas (étapes 1 et 2)", () => {
  test("s'inscrire en se déclarant admin : 422, aucun compte créé", async () => {
    const res = await refused(() =>
      call("/v1/users", {
        token: null,
        json: {
          email: "pirate@example.test",
          password: "un-mot-de-passe-solide",
          firstName: "Pirate",
          phone: "+33600000001",
          role: "admin",
        },
      }),
    );
    expect(res.status).toBe(422);
    expect(res.body.error.details).toContainEqual({
      field: "role",
      issue: "champ inconnu",
    });
  });

  test("deviner si un compte existe : même 401, même corps, compte connu ou non", async () => {
    await call("/v1/users", {
      token: null,
      json: {
        email: "connue@example.test",
        password: "le-vrai-mot-de-passe",
        firstName: "Connue",
        phone: "+33600000002",
      },
    });
    const [known, unknown] = await refused(() =>
      Promise.all([
        call("/v1/tokens", {
          token: null,
          json: { email: "connue@example.test", password: "mauvais-essai-1" },
        }),
        call("/v1/tokens", {
          token: null,
          json: { email: "inconnue@example.test", password: "mauvais-essai-1" },
        }),
      ]),
    );
    expect(known.status).toBe(401);
    expect(known.body.error.code).toBe("INVALID_CREDENTIALS");
    expect(unknown.text).toBe(known.text);
  });
});

describe("règle 2 : un jeton est signé, vérifié et expire (étapes 2 et 3)", () => {
  test('jeton non signé (alg "none") qui se dit admin : 401', async () => {
    const unsigned = `${b64url({ alg: "none", typ: "JWT" })}.${b64url({
      sub: w.userId,
      role: "admin",
      iat: now(),
      exp: now() + 600,
    })}.`;
    const res = await refused(() =>
      call("/v1/admin/orders", { token: unsigned }),
    );
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("UNAUTHENTICATED");
  });

  test("vrai jeton de client dont on réécrit le rôle en admin : 401", async () => {
    const [header, payload, signature] = (await tokenFor(w.userId)).split(".");
    const content = JSON.parse(
      Buffer.from(payload as string, "base64url").toString(),
    );
    const forged = `${header}.${b64url({ ...content, role: "admin" })}.${signature}`;
    const res = await refused(() =>
      call("/v1/admin/orders", { token: forged }),
    );
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("UNAUTHENTICATED");
  });

  test("jeton volé mais expiré : 401 TOKEN_EXPIRED", async () => {
    const expired = await sign(
      { sub: w.userId, role: "client", iat: now() - 1000, exp: now() - 10 },
      TEST_AUTH.secret,
      "HS256",
    );
    const res = await refused(() => createOrder(call, w, { token: expired }));
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("TOKEN_EXPIRED");
  });
});

describe("règle 3 : chacun ses données (étape 4)", () => {
  test("changer l'id dans l'URL pour lire, payer ou lire le profil d'un autre : 404", async () => {
    const order = await createOrder(call, w);
    const thief = await makeUser("client", "Voleur");
    const [read, pay, profile] = await refused(() =>
      Promise.all([
        call(`/v1/orders/${order.body.id}`, { token: thief.token }),
        call(`/v1/orders/${order.body.id}/payments`, {
          token: thief.token,
          json: { method: "card" },
          headers: { "idempotency-key": "cle-attaque-0001" },
        }),
        call(`/v1/users/${w.userId}`, { token: thief.token }),
      ]),
    );
    expect([read.status, pay.status, profile.status]).toEqual([404, 404, 404]);
    expect(read.body.error.code).toBe("ORDER_NOT_FOUND");
    expect(profile.body.error.code).toBe("USER_NOT_FOUND");
  });
});

describe("règle 4 : refus par défaut, chaque route dit à qui elle s'ouvre (étape 5)", () => {
  test("un client appelle la route admin, puis se déclare livreur : 403", async () => {
    const order = await createOrder(call, w);
    await sql`UPDATE orders SET status = 'paid' WHERE id = ${order.body.id}`;
    const [admin, deliver] = await refused(() =>
      Promise.all([
        call("/v1/admin/orders"),
        call(`/v1/orders/${order.body.id}`, {
          method: "PATCH",
          json: { status: "delivered" },
        }),
      ]),
    );
    expect([admin.status, deliver.status]).toEqual([403, 403]);
    expect(admin.body.error.code).toBe("FORBIDDEN");
    expect(deliver.body.error.code).toBe("FORBIDDEN");
  });
});

describe("règle 5 : limiter les essais de mot de passe (étape 6)", () => {
  test("6 mots de passe en série : 429 avec Retry-After, même le bon est refusé", async () => {
    const own = client(makeApp());
    await own("/v1/users", {
      token: null,
      json: {
        email: "cible@example.test",
        password: "le-vrai-mot-de-passe",
        firstName: "Cible",
        phone: "+33600000003",
      },
    });
    const tryPassword = (password: string) =>
      own("/v1/tokens", {
        token: null,
        json: { email: "cible@example.test", password },
      });
    const statuses = await refused(async () => {
      const seen: number[] = [];
      for (let i = 1; i <= 6; i++)
        seen.push((await tryPassword(`essai-${i}-faux`)).status);
      return seen;
    });
    expect(statuses).toEqual([401, 401, 401, 401, 401, 429]);
    const right = await tryPassword("le-vrai-mot-de-passe");
    expect(right.status).toBe(429);
    expect(right.body.error.code).toBe("LOGIN_LOCKED");
    expect(Number(right.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(right.body.accessToken).toBeUndefined();
  });
});

describe("règle 6 : le client n'envoie que les champs et valeurs prévus (étape 7)", () => {
  test("rôle admin glissé dans son profil, prix à 0, quantité négative, statut inventé : 422", async () => {
    const order = await createOrder(call, w);
    const courier = await makeUser("courier", "Lou");
    await sql`UPDATE orders SET courier_id = ${courier.id}, status = 'paid' WHERE id = ${order.body.id}`;
    const responses = await refused(() =>
      Promise.all([
        call(`/v1/users/${w.userId}`, {
          method: "PATCH",
          json: { role: "admin" },
        }),
        call("/v1/orders", {
          json: {
            restaurantId: w.restaurantId,
            items: [{ dishId: w.dishA.id, quantity: 2 }],
            price: 0,
          },
        }),
        createOrder(call, w, {
          items: [{ dishId: w.dishA.id, quantity: -5 }],
        }),
        call(`/v1/orders/${order.body.id}`, {
          method: "PATCH",
          token: courier.token,
          json: { status: "refunded" },
        }),
      ]),
    );
    for (const res of responses) {
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    }
  });
});

describe("règle 7 : une requête SQL ne se construit jamais avec du texte reçu (étape 8)", () => {
  test("' OR '1'='1 et DROP TABLE dans la recherche : 0 résultat, table intacte", async () => {
    const results = await refused(() =>
      Promise.all(
        ["' OR '1'='1", "x'; DROP TABLE restaurants; --", "%%"].map((q) =>
          call(`/v1/restaurants?q=${encodeURIComponent(q)}`),
        ),
      ),
    );
    for (const res of results) {
      expect(res.status).toBe(200);
      expect(res.body.data).toEqual([]);
    }
    // Témoin : la même route trouve bien ce qui existe.
    const found = await call("/v1/restaurants?q=chez");
    expect(found.body.data.map((r: { name: string }) => r.name)).toEqual([
      "Chez Test",
    ]);
  });
});

describe("règle 8 : aucun secret dans le code (étape 9)", () => {
  test("un jeton signé avec une clé trouvée dans le dépôt n'ouvre pas une API configurée par .env", async () => {
    // L'API telle qu'en production : clé aléatoire venue de l'environnement.
    const realKey = crypto.getRandomValues(new Uint8Array(32)).toHex();
    const api: Call = client(
      createApp(sql, {
        auth: { secret: realKey, ttlSeconds: 900 },
        rateLimit: {
          capacity: 100_000,
          refillPerSec: 100_000,
          trustProxy: true,
        },
      }),
    );
    // Toutes les clés qu'un lecteur du dépôt peut trouver.
    const keysInRepo = [
      TEST_AUTH.secret,
      "miamzy_dev",
      "ci_only_not_a_secret",
      "secret",
      "changeme",
    ];
    for (const key of keysInRepo) {
      const forged = await sign(
        { sub: w.userId, role: "admin", iat: now(), exp: now() + 600 },
        key,
        "HS256",
      );
      const res = await refused(() =>
        api("/v1/admin/orders", { token: forged }),
      );
      expect(res.status).toBe(401);
    }
    // Témoin : la vraie clé, elle, ouvre la route.
    const real = await sign(
      { sub: w.userId, role: "client", iat: now(), exp: now() + 600 },
      realKey,
      "HS256",
    );
    expect((await api("/v1/orders", { token: real })).status).toBe(200);
  });

  test("une clé de signature courte ou absente : l'API refuse de démarrer", () => {
    expect(() => parseJwtSecret(undefined)).toThrow("JWT_SECRET manquant");
    expect(() => parseJwtSecret("secret")).toThrow("JWT_SECRET trop courte");
    expect(parseJwtSecret("a".repeat(32))).toHaveLength(32);
  });
});

describe("règle 9 : un jeton limité au strict nécessaire (étape 10)", () => {
  test("jeton partenaire : écrire 403, autre restaurant 404, révoqué 401", async () => {
    const issued = await issuePartner(
      sql,
      "Stats Resto",
      w.restaurantId,
      TEST_AUTH.secret,
    );
    if (!issued) throw new Error("partenaire non créé");
    const [other] =
      await sql`INSERT INTO restaurants (name) VALUES ('Autre') RETURNING id`;
    const order = await createOrder(call, w);
    const token = issued.token;

    const [create, pay, elsewhere] = await refused(() =>
      Promise.all([
        createOrder(call, w, { token }),
        call(`/v1/orders/${order.body.id}/payments`, {
          token,
          json: { method: "card" },
          headers: { "idempotency-key": "cle-attaque-0002" },
        }),
        call(`/v1/restaurants/${other.id}/orders`, { token }),
      ]),
    );
    expect([create.status, pay.status, elsewhere.status]).toEqual([
      403, 403, 404,
    ]);

    await revokePartner(sql, issued.partnerId);
    const revoked = await refused(() =>
      call(`/v1/restaurants/${w.restaurantId}/orders`, { token }),
    );
    expect(revoked.status).toBe(401);
    expect(revoked.body.error.code).toBe("TOKEN_REVOKED");
  });
});
