import { beforeEach, describe, expect, test } from "bun:test";
import { decode } from "hono/jwt";
import { PARTNER_TTL_SECONDS } from "../src/auth";
import { issuePartner } from "../src/partners";
import {
  client,
  createOrder,
  isErrorShape,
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
