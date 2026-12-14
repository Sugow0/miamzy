import { beforeEach, describe, expect, test } from "bun:test";
import { decode, sign } from "hono/jwt";
import { parse } from "yaml";
import { PARTNER_TTL_SECONDS } from "../src/auth";
import { checkScopes } from "../src/contract";
import { issuePartner, revokePartner } from "../src/partners";
import {
  client,
  createOrder,
  isErrorShape,
  makeApp,
  makeUser,
  makeWorld,
  resetDb,
  sql,
  TEST_AUTH,
  type World,
} from "./helpers";

// Bloc 2, étape 10 : un jeton partenaire en lecture seule, limité aux commandes
// d'un restaurant (D37 à D39).

let w: World;
const call = client();
const count = async (table: "orders" | "payments" | "partners") =>
  (await sql`SELECT count(*)::int AS n FROM ${sql(table)}`)[0].n as number;

const issue = async (restaurantId: string, name = "Stats Resto") => {
  const issued = await issuePartner(sql, name, restaurantId, TEST_AUTH.secret);
  if (!issued) throw new Error("restaurant inconnu");
  return issued;
};

beforeEach(async () => {
  await resetDb();
  w = await makeWorld();
});

describe("ce que dit le jeton partenaire (D37)", () => {
  test("émission : une ligne partners, un jeton HS256 de 30 jours qui dit rôle, portée et restaurant", async () => {
    const { partnerId, token } = await issue(w.restaurantId);
    const [row] =
      await sql`SELECT name, restaurant_id, revoked_at FROM partners WHERE id = ${partnerId}`;
    expect(row).toEqual({
      name: "Stats Resto",
      restaurant_id: w.restaurantId,
      revoked_at: null,
    });

    const { header, payload } = decode(token);
    expect(header.alg).toBe("HS256");
    expect(Object.keys(payload).sort()).toEqual([
      "exp",
      "iat",
      "restaurantId",
      "role",
      "scope",
      "sub",
    ]);
    expect(payload).toMatchObject({
      sub: partnerId,
      role: "partner",
      scope: "orders:read",
      restaurantId: w.restaurantId,
    });
    expect((payload.exp as number) - (payload.iat as number)).toBe(
      PARTNER_TTL_SECONDS,
    );
    expect(PARTNER_TTL_SECONDS).toBe(30 * 24 * 3600);
    // Le nom du partenaire n'est pas dans le jeton : il est lisible sans la clé.
    expect(JSON.stringify(payload)).not.toContain("Stats Resto");
  });

  test("restaurant inconnu : aucun jeton, aucune ligne", async () => {
    const issued = await issuePartner(
      sql,
      "Stats Resto",
      "01900000-0000-7000-8000-000000000000",
      TEST_AUTH.secret,
    );
    expect(issued).toBeNull();
    expect(await count("partners")).toBe(0);
  });

  test("créer ou payer une commande avec le jeton partenaire : 403, rien d'écrit", async () => {
    const { token } = await issue(w.restaurantId);
    const created = await createOrder(call, w, { token });
    expect(created.status).toBe(403);
    expect(isErrorShape(created.body)).toBe(true);
    expect(created.body.error.code).toBe("FORBIDDEN");
    expect(await count("orders")).toBe(0);

    const order = await createOrder(call, w);
    const paid = await call(`/v1/orders/${order.body.id}/payments`, {
      token,
      json: { method: "card" },
      headers: { "idempotency-key": "cle-partenaire-01" },
    });
    expect(paid.status).toBe(403);
    expect(paid.body.error.code).toBe("FORBIDDEN");
    expect(await count("payments")).toBe(0);
    const [{ status }] =
      await sql`SELECT status FROM orders WHERE id = ${order.body.id}`;
    expect(status).toBe("pending");
  });

  test("aucune autre route existante : 403 partout, sans aucune donnée", async () => {
    const { token } = await issue(w.restaurantId);
    const order = await createOrder(call, w);
    await sql`UPDATE orders SET status = 'paid' WHERE id = ${order.body.id}`;
    const responses = await Promise.all([
      call("/v1/orders", { token }),
      call(`/v1/orders/${order.body.id}`, { token }),
      call(`/v1/users/${w.userId}`, { token }),
      call("/v1/admin/orders", { token }),
      call("/v1/restaurants?q=test", { token }),
      call(`/v1/users/${w.userId}`, {
        method: "PATCH",
        token,
        json: { firstName: "Pirate" },
      }),
      call(`/v1/orders/${order.body.id}`, {
        method: "PATCH",
        token,
        json: { status: "delivered" },
      }),
    ]);
    for (const res of responses) {
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("FORBIDDEN");
      expect(res.text).not.toContain(order.body.id);
    }
    const [{ status }] =
      await sql`SELECT status FROM orders WHERE id = ${order.body.id}`;
    expect(status).toBe("paid");
  });

  test("témoin : un client garde l'accès à ses routes", async () => {
    await issue(w.restaurantId);
    const res = await createOrder(call, w);
    expect(res.status).toBe(201);
    const other = await makeUser("client");
    expect((await call("/v1/orders", { token: other.token })).status).toBe(200);
  });
});

/** Un jeton signé avec la clé des tests, au contenu choisi par le test. */
const signed = (payload: Record<string, unknown>) => {
  const now = Math.floor(Date.now() / 1000);
  return sign(
    { iat: now, exp: now + 600, ...payload },
    TEST_AUTH.secret,
    "HS256",
  );
};

/** Réécrit le contenu d'un jeton en gardant sa signature d'origine. */
const tamper = (token: string, change: Record<string, unknown>) => {
  const [header, payload, signature] = token.split(".");
  const content = JSON.parse(
    Buffer.from(payload as string, "base64url").toString(),
  );
  const forged = Buffer.from(
    JSON.stringify({ ...content, ...change }),
  ).toString("base64url");
  return `${header}.${forged}.${signature}`;
};

describe("lire les commandes de son restaurant (D38)", () => {
  let bob: Awaited<ReturnType<typeof makeUser>>;
  let courier: Awaited<ReturnType<typeof makeUser>>;
  let otherRestaurantId: string;
  let ownOrderIds: string[];
  let otherOrderId: string;

  beforeEach(async () => {
    bob = await makeUser("client", "Bob");
    courier = await makeUser("courier", "Karim");
    ownOrderIds = [
      (await createOrder(call, w)).body.id,
      (await createOrder(call, w)).body.id,
      (await createOrder(call, w, { token: bob.token })).body.id,
    ];
    await sql`UPDATE orders SET status = 'paid', courier_id = ${courier.id} WHERE id = ${ownOrderIds[0]}`;
    const [restaurant] =
      await sql`INSERT INTO restaurants (name) VALUES ('Ailleurs') RETURNING id`;
    otherRestaurantId = restaurant.id;
    const [dish] = await sql`
      INSERT INTO dishes (restaurant_id, name, price_cents) VALUES (${otherRestaurantId}, 'Plat C', 800) RETURNING id`;
    otherOrderId = (
      await call("/v1/orders", {
        token: bob.token,
        json: {
          restaurantId: otherRestaurantId,
          items: [{ dishId: dish.id, quantity: 1 }],
        },
      })
    ).body.id;
  });

  test("les commandes de son restaurant : 200, toutes et seulement elles", async () => {
    const { token } = await issue(w.restaurantId);
    const res = await call(`/v1/restaurants/${w.restaurantId}/orders`, {
      token,
    });
    expect(res.status).toBe(200);
    const ids = res.body.data.map((o: { id: string }) => o.id);
    expect(new Set(ids)).toEqual(new Set(ownOrderIds));
    expect(ids).not.toContain(otherOrderId);
    expect(res.body.nextCursor).toBeNull();
  });

  test("ni client ni livreur dans la réponse : clés exactes, aucun de leurs identifiants (avec témoin positif)", async () => {
    const { token } = await issue(w.restaurantId);
    const res = await call(`/v1/restaurants/${w.restaurantId}/orders`, {
      token,
    });
    for (const order of res.body.data) {
      expect(Object.keys(order).sort()).toEqual([
        "createdAt",
        "currency",
        "discountCents",
        "id",
        "items",
        "status",
        "totalCents",
      ]);
    }
    const found = (text: string, values: string[]) =>
      values.filter((v) => text.includes(v));
    // Détecteur : aucun identifiant de client ni de livreur, sous aucune clé.
    expect(found(res.text, [w.userId, bob.id, courier.id])).toEqual([]);
    // Témoin positif : le même détecteur trouve les identifiants présents
    // (les commandes ici, le client dans la liste du client), il n'est pas muet.
    expect(found(res.text, ownOrderIds)).toEqual(ownOrderIds);
    const mine = await call("/v1/orders");
    expect(found(mine.text, [w.userId])).toEqual([w.userId]);
  });

  test("les commandes d'un autre restaurant : 404, même corps qu'un restaurant inexistant", async () => {
    const { token } = await issue(w.restaurantId);
    const other = await call(`/v1/restaurants/${otherRestaurantId}/orders`, {
      token,
    });
    const unknown = await call(
      "/v1/restaurants/01900000-0000-7000-8000-000000000000/orders",
      { token },
    );
    expect(other.status).toBe(404);
    expect(other.body.error.code).toBe("RESTAURANT_NOT_FOUND");
    expect(other.text).toBe(unknown.text);
    expect(other.text).not.toContain(otherOrderId);
  });

  test("même pagination que GET /v1/orders : limite, curseur, plafond à 100", async () => {
    const { token } = await issue(w.restaurantId);
    const url = `/v1/restaurants/${w.restaurantId}/orders`;
    const first = await call(`${url}?limit=2`, { token });
    expect(first.body.data).toHaveLength(2);
    expect(first.body.nextCursor).toEqual(expect.any(String));
    const second = await call(
      `${url}?limit=2&cursor=${first.body.nextCursor}`,
      {
        token,
      },
    );
    expect(second.body.data).toHaveLength(1);
    expect(second.body.nextCursor).toBeNull();
    const all = [...first.body.data, ...second.body.data].map(
      (o: { id: string }) => o.id,
    );
    expect(new Set(all)).toEqual(new Set(ownOrderIds));
    expect((await call(`${url}?limit=101`, { token })).status).toBe(400);
  });

  test("un compte (client, livreur, admin) sur la route partenaire : 403, sans donnée", async () => {
    const admin = await makeUser("admin");
    for (const token of [undefined, courier.token, admin.token]) {
      const res = await call(`/v1/restaurants/${w.restaurantId}/orders`, {
        token,
      });
      expect(res.status).toBe(403);
      expect(res.body.error.message).toBe("Action réservée au rôle : partner.");
      expect(res.body.data).toBeUndefined();
    }
  });
});

describe("la portée est vérifiée dans operation() (D38)", () => {
  test("un jeton partenaire sans portée, sur l'opération qui en exige une : 403", async () => {
    const { partnerId } = await issue(w.restaurantId);
    const token = await signed({
      sub: partnerId,
      role: "partner",
      restaurantId: w.restaurantId,
    });
    const res = await call(`/v1/restaurants/${w.restaurantId}/orders`, {
      token,
    });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("FORBIDDEN");
    expect(res.body.error.message).toBe(
      "Action réservée aux jetons de portée : orders:read.",
    );
  });

  test("un jeton qui porte une portée n'atteint que les opérations qui la déclarent : 403 ailleurs, même pour un rôle client", async () => {
    const limited = await signed({
      sub: w.userId,
      role: "client",
      scope: "orders:read",
    });
    const created = await createOrder(call, w, { token: limited });
    expect(created.status).toBe(403);
    expect(created.body.error.message).toBe(
      "Ce jeton a une portée limitée qui ne couvre pas cette action.",
    );
    expect(await count("orders")).toBe(0);
    expect((await call("/v1/orders", { token: limited })).status).toBe(403);
    // Témoin : le même contenu sans portée ouvre ces deux routes.
    const full = await signed({ sub: w.userId, role: "client" });
    expect((await createOrder(call, w, { token: full })).status).toBe(201);
    expect((await call("/v1/orders", { token: full })).status).toBe(200);
  });

  test("jeton partenaire falsifié (restaurant ou portée réécrits sans re-signer) : 401", async () => {
    const { token } = await issue(w.restaurantId);
    const [other] =
      await sql`INSERT INTO restaurants (name) VALUES ('Ailleurs') RETURNING id`;
    const otherRestaurant = tamper(token, { restaurantId: other.id });
    const widerScope = tamper(token, { scope: "orders:write" });
    const res1 = await call(`/v1/restaurants/${other.id}/orders`, {
      token: otherRestaurant,
    });
    const res2 = await call(`/v1/restaurants/${w.restaurantId}/orders`, {
      token: widerScope,
    });
    for (const res of [res1, res2]) {
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe("UNAUTHENTICATED");
    }
    // Témoin : le jeton d'origine, lui, est accepté.
    const ok = await call(`/v1/restaurants/${w.restaurantId}/orders`, {
      token,
    });
    expect(ok.status).toBe(200);
  });

  test("x-scopes mal écrit dans le contrat : refus au démarrage", () => {
    expect(checkScopes("op", ["orders:read"])).toEqual(["orders:read"]);
    expect(checkScopes("op", undefined)).toEqual([]);
    expect(() => checkScopes("op", ["order:read"])).toThrow("x-scopes");
    expect(() => checkScopes("op", "orders:read")).toThrow("x-scopes");
    expect(() => checkScopes("op", [])).toThrow("x-scopes");
  });
});

describe("retirer l'accès à un partenaire (D39)", () => {
  const list = (token: string) =>
    call(`/v1/restaurants/${w.restaurantId}/orders`, { token });

  test("révoqué : 401 TOKEN_REVOKED dès l'appel suivant ; un autre partenaire et les comptes continuent", async () => {
    const stats = await issue(w.restaurantId, "Stats Resto");
    const compta = await issue(w.restaurantId, "Compta Resto");
    expect((await list(stats.token)).status).toBe(200);

    expect(await revokePartner(sql, stats.partnerId)).toBe("revoked");

    const refused = await list(stats.token);
    expect(refused.status).toBe(401);
    expect(isErrorShape(refused.body)).toBe(true);
    expect(refused.body.error.code).toBe("TOKEN_REVOKED");
    expect(refused.body.data).toBeUndefined();
    // Les autres ne sont pas touchés : même clé, même restaurant, rien à refaire.
    expect((await list(compta.token)).status).toBe(200);
    expect((await call("/v1/orders")).status).toBe(200);
    const rows = await sql`
      SELECT name, revoked_at IS NOT NULL AS revoked FROM partners ORDER BY name`;
    expect(rows).toEqual([
      { name: "Compta Resto", revoked: false },
      { name: "Stats Resto", revoked: true },
    ]);
  });

  test("révoqué : 401 sur toute route, avant même le refus du rôle (403)", async () => {
    const { partnerId, token } = await issue(w.restaurantId);
    await revokePartner(sql, partnerId);
    const res = await createOrder(call, w, { token });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("TOKEN_REVOKED");
    expect(await count("orders")).toBe(0);
  });

  test("un jeton bien signé pour un partenaire inconnu (ligne absente) : 401 TOKEN_REVOKED", async () => {
    const token = await signed({
      sub: "01900000-0000-7000-8000-000000000001",
      role: "partner",
      scope: "orders:read",
      restaurantId: w.restaurantId,
    });
    const res = await list(token);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("TOKEN_REVOKED");
  });

  test("révoquer deux fois, ou un inconnu : rien ne change", async () => {
    const { partnerId } = await issue(w.restaurantId);
    expect(await revokePartner(sql, partnerId)).toBe("revoked");
    const [{ revoked_at: first }] =
      await sql`SELECT revoked_at FROM partners WHERE id = ${partnerId}`;
    expect(await revokePartner(sql, partnerId)).toBe("already_revoked");
    const [{ revoked_at: second }] =
      await sql`SELECT revoked_at FROM partners WHERE id = ${partnerId}`;
    expect(second).toEqual(first);
    expect(
      await revokePartner(sql, "01900000-0000-7000-8000-000000000002"),
    ).toBe("unknown");
  });

  test("un compte ne paie aucune lecture de plus : la table partners n'est relue que pour un partenaire", async () => {
    // Espion qui garde le texte de chaque requête SQL envoyée par l'application.
    const queries: string[] = [];
    const spy = new Proxy(sql, {
      apply(target, thisArg, args) {
        if (Array.isArray(args[0])) queries.push(args[0].join("?"));
        return Reflect.apply(target, thisArg, args);
      },
    });
    const spied = client(makeApp({}, spy));
    const readsPartners = () =>
      queries.filter((q) => q.includes("FROM partners")).length;

    expect((await spied(`/v1/users/${w.userId}`)).status).toBe(200);
    expect(queries.length).toBeGreaterThan(0);
    expect(readsPartners()).toBe(0);
    // Témoin : avec un jeton partenaire, la ligne est relue une fois par requête.
    const { token } = await issue(w.restaurantId);
    await spied(`/v1/restaurants/${w.restaurantId}/orders`, { token });
    await spied(`/v1/restaurants/${w.restaurantId}/orders`, { token });
    expect(readsPartners()).toBe(2);
  });
});

describe("revue de la PR #25", () => {
  test("chaque route du code est au même chemin et à la même méthode dans le contrat, et inversement", async () => {
    type Spec = {
      paths: Record<string, Record<string, { operationId: string }>>;
    };
    const spec = parse(
      await Bun.file(
        new URL("../../../contracts/openapi.yaml", import.meta.url),
      ).text(),
    ) as Spec;
    const inContract = Object.entries(spec.paths).flatMap(([path, methods]) =>
      Object.keys(methods).map((m) => `${m.toUpperCase()} ${path}`),
    );
    // Routes montées dans Hono (`:id` devient `{id}`), sans les middlewares.
    const inCode = makeApp()
      .routes.filter((r) => r.method !== "ALL")
      .map((r) => `${r.method} ${r.path.replace(/:(\w+)/g, "{$1}")}`);
    expect(inCode.sort()).toEqual(inContract.sort());
    // Les deux opérations qu'une fusion a mélangées (une `patch` rattachée au
    // mauvais chemin) : chacune à sa place.
    expect(spec.paths["/v1/users/{id}"]?.patch?.operationId).toBe("updateUser");
    expect(
      Object.keys(spec.paths["/v1/restaurants/{id}/orders"] ?? {}),
    ).toEqual(["get"]);
  });

  test("un UUID n'est pas sensible à la casse : émis en majuscules, le jeton porte l'id de la base", async () => {
    const { token } = await issue(w.restaurantId.toUpperCase());
    expect(decode(token).payload.restaurantId).toBe(w.restaurantId);
    for (const id of [w.restaurantId, w.restaurantId.toUpperCase()]) {
      const res = await call(`/v1/restaurants/${id}/orders`, { token });
      expect(res.status).toBe(200);
    }
  });

  test("et l'inverse : un jeton qui porte l'id en majuscules ouvre l'URL en minuscules", async () => {
    const { partnerId } = await issue(w.restaurantId);
    const token = await signed({
      sub: partnerId,
      role: "partner",
      scope: "orders:read",
      restaurantId: w.restaurantId.toUpperCase(),
    });
    const res = await call(`/v1/restaurants/${w.restaurantId}/orders`, {
      token,
    });
    expect(res.status).toBe(200);
  });

  test("la base refuse un nom de partenaire sans caractère visible (tabulations, sauts de ligne) ou trop long", async () => {
    const insert = async (name: string) =>
      sql`INSERT INTO partners (name, restaurant_id) VALUES (${name}, ${w.restaurantId})`;
    for (const name of ["   ", "\t\n", "x".repeat(101)]) {
      await expect(insert(name)).rejects.toThrow("partners_name_not_blank");
    }
    // Témoin : un nom normal, et 100 caractères accentués, passent.
    await insert("Stats Resto");
    await insert("é".repeat(100));
    expect(await count("partners")).toBe(2);
  });
});
