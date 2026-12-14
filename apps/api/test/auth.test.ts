import { beforeEach, describe, expect, test } from "bun:test";
import { operation, publicOperation } from "../src/http";
import {
  client,
  countingSql,
  createOrder,
  isErrorShape,
  makeApp,
  makeWorld,
  resetDb,
  sql,
  tokenFor,
  type World,
} from "./helpers";

let w: World;
beforeEach(async () => {
  await resetDb();
  w = await makeWorld();
});

describe("privé par défaut (bloc 2, étape 2)", () => {
  test("les 5 routes du TP 1 sans jeton : 401, et la base n'est jamais lue", async () => {
    const spy = countingSql(sql);
    const call = client(makeApp({}, spy.sql));
    const anyId = w.userId;
    const calls = [
      call("/v1/orders", { token: null }),
      call(`/v1/orders/${anyId}`, { token: null }),
      call("/v1/orders", {
        token: null,
        json: { restaurantId: w.restaurantId, items: [] },
      }),
      call(`/v1/orders/${anyId}/payments`, {
        token: null,
        json: { method: "card" },
        headers: { "idempotency-key": "cle-de-test-001" },
      }),
      call(`/v1/users/${anyId}`, { token: null }),
    ];
    for (const res of await Promise.all(calls)) {
      expect(res.status).toBe(401);
      expect(isErrorShape(res.body)).toBe(true);
      expect(res.body.error.code).toBe("UNAUTHENTICATED");
    }
    expect(spy.calls()).toBe(0);
  });

  test("un jeton illisible ou un autre schéma que Bearer : 401", async () => {
    const call = client();
    for (const authorization of [
      "Bearer n-importe-quoi",
      `Basic ${btoa("lea:secret")}`,
      "Bearer",
    ]) {
      const res = await call("/v1/orders", {
        token: null,
        headers: { authorization },
      });
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe("UNAUTHENTICATED");
    }
  });

  test("en-tête Authorization : plusieurs espaces acceptés, du texte après le jeton refusé", async () => {
    const [user] = await sql`SELECT id FROM users LIMIT 1`;
    const token = await tokenFor(user.id, "client");
    const call = client();
    const doubleSpace = await call("/v1/orders", {
      token: null,
      headers: { authorization: `Bearer  ${token}` },
    });
    expect(doubleSpace.status).toBe(200);
    const trailing = await call("/v1/orders", {
      token: null,
      headers: { authorization: `Bearer ${token} autre-chose` },
    });
    expect(trailing.status).toBe(401);
  });

  test("avec un jeton valide, les routes répondent comme avant", async () => {
    const res = await client()("/v1/orders");
    expect(res.status).toBe(200);
  });

  test("l'inscription reste publique : 201 sans jeton", async () => {
    const res = await client()("/v1/users", {
      token: null,
      json: {
        email: "nouveau@example.test",
        password: "un mot de passe assez long",
        firstName: "Nouveau",
        phone: "+33600000002",
      },
    });
    expect(res.status).toBe(201);
  });

  test("la commande est créée au nom du jeton, et userId dans le corps est refusé", async () => {
    const res = await createOrder(client(), w);
    expect(res.status).toBe(201);
    expect(res.body.userId).toBe(w.userId);

    const [other] = await sql`
      INSERT INTO users (first_name, email, phone, password_hash)
      VALUES ('Autre', 'autre@example.test', '+33600000003', 'x') RETURNING id`;
    const forged = await client()("/v1/orders", {
      json: {
        userId: other.id,
        restaurantId: w.restaurantId,
        items: [{ dishId: w.dishA.id, quantity: 1 }],
      },
    });
    expect(forged.status).toBe(422);
    expect(forged.body.error.details[0]).toEqual({
      field: "userId",
      issue: "champ inconnu",
    });
    const [{ n }] =
      await sql`SELECT count(*)::int AS n FROM orders WHERE user_id = ${other.id}`;
    expect(n).toBe(0);
  });

  test("code et contrat doivent dire la même chose : sinon l'API refuse de démarrer", () => {
    expect(() =>
      publicOperation("getOrder", async (c) => c.body(null)),
    ).toThrow(/privée dans le contrat/);
    expect(() => operation("createUser", async (c) => c.body(null))).toThrow(
      /publique dans le contrat/,
    );
  });

  test("une route écrite sans déclaration d'accès ne renvoie jamais de succès", async () => {
    const app = makeApp();
    app.get("/v1/oubliee", (c) => c.json({ secret: "ne doit pas sortir" }));
    const res = await client(app)("/v1/oubliee", { token: null });
    expect(res.status).toBe(500);
    expect(res.text).not.toContain("ne doit pas sortir");
  });

  test("témoin : le jeton d'un client fabriqué par les tests est bien accepté", async () => {
    const res = await client()(`/v1/users/${w.userId}`, {
      token: await tokenFor(w.userId),
    });
    expect(res.status).toBe(200);
  });
});
