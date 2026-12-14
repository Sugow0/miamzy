import { beforeEach, describe, expect, test } from "bun:test";
import { checkRoles } from "../src/contract";
import {
  client,
  createOrder,
  isErrorShape,
  makeUser,
  makeWorld,
  resetDb,
  sql,
  type World,
} from "./helpers";

// Étape 5 du bloc 2 : le rôle est contrôlé à un seul endroit (operation()),
// d'après les `x-roles` du contrat. Le handler ne s'exécute pas sans ce contrôle.

let w: World;
const call = client();
const count = async (table: "orders" | "payments") =>
  (await sql`SELECT count(*)::int AS n FROM ${sql(table)}`)[0].n as number;

beforeEach(async () => {
  await resetDb();
  w = await makeWorld();
});

describe("rôles déclarés dans le contrat (bloc 2, étape 5)", () => {
  test("un livreur et un admin ne créent pas de commande : 403, rien d'écrit", async () => {
    for (const role of ["courier", "admin"] as const) {
      const other = await makeUser(role);
      const res = await createOrder(call, w, { token: other.token });
      expect(res.status).toBe(403);
      expect(isErrorShape(res.body)).toBe(true);
      expect(res.body.error.code).toBe("FORBIDDEN");
      expect(res.body.error.message).toBe("Action réservée au rôle : client.");
    }
    expect(await count("orders")).toBe(0);
  });

  test("un admin ne paie pas la commande d'un client : 403, rien d'écrit", async () => {
    const order = await createOrder(call, w);
    const admin = await makeUser("admin");
    const res = await call(`/v1/orders/${order.body.id}/payments`, {
      token: admin.token,
      json: { method: "card" },
      headers: { "idempotency-key": "cle-admin-paie-01" },
    });
    expect(res.status).toBe(403);
    expect(await count("payments")).toBe(0);
  });

  test("le rôle est contrôlé avant le corps : un livreur reçoit 403 même avec un corps invalide", async () => {
    const courier = await makeUser("courier");
    const res = await call("/v1/orders", {
      token: courier.token,
      raw: "{pas du json",
    });
    expect(res.status).toBe(403);
  });

  test("témoin : le client, lui, crée sa commande", async () => {
    const res = await createOrder(call, w);
    expect(res.status).toBe(201);
    expect(await count("orders")).toBe(1);
  });
});

describe("routes réservées (bloc 2, étape 5)", () => {
  let bob: Awaited<ReturnType<typeof makeUser>>;
  beforeEach(async () => {
    bob = await makeUser("client", "Bob");
    await createOrder(call, w);
    await createOrder(call, w, { token: bob.token });
  });

  test("la route admin liste les commandes de tous les clients", async () => {
    const admin = await makeUser("admin");
    const res = await call("/v1/admin/orders", { token: admin.token });
    expect(res.status).toBe(200);
    const owners = new Set(
      res.body.data.map((o: { userId: string }) => o.userId),
    );
    expect(owners).toEqual(new Set([w.userId, bob.id]));
  });

  test("la route admin : 403 pour un client et un livreur, 401 sans jeton", async () => {
    const courier = await makeUser("courier");
    const asClient = await call("/v1/admin/orders");
    const asCourier = await call("/v1/admin/orders", { token: courier.token });
    const anonymous = await call("/v1/admin/orders", { token: null });
    expect(asClient.status).toBe(403);
    expect(asClient.body.error.message).toBe(
      "Action réservée au rôle : admin.",
    );
    expect(asClient.body.data).toBeUndefined();
    expect(asCourier.status).toBe(403);
    expect(anonymous.status).toBe(401);
  });
});

describe("marquer une commande livrée (bloc 2, étape 5)", () => {
  let courier: Awaited<ReturnType<typeof makeUser>>;
  let orderId: string;
  const deliver = (
    token: string | undefined,
    id = orderId,
    status = "delivered",
  ) => call(`/v1/orders/${id}`, { method: "PATCH", token, json: { status } });
  const statusOf = async (id = orderId) =>
    (await sql`SELECT status FROM orders WHERE id = ${id}`)[0].status as string;

  beforeEach(async () => {
    courier = await makeUser("courier", "Karim");
    orderId = (await createOrder(call, w)).body.id;
    await sql`UPDATE orders SET status = 'paid', courier_id = ${courier.id} WHERE id = ${orderId}`;
  });

  test("le livreur passe sa commande payée à « livrée »", async () => {
    const res = await deliver(courier.token);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("delivered");
    expect(await statusOf()).toBe("delivered");
  });

  test("le client ne peut pas : 403, statut inchangé", async () => {
    const res = await deliver(undefined);
    expect(res.status).toBe(403);
    expect(res.body.error.message).toBe("Action réservée au rôle : courier.");
    expect(await statusOf()).toBe("paid");
  });

  test("un autre livreur : 404, comme une commande inexistante, statut inchangé", async () => {
    const other = await makeUser("courier", "Paul");
    const res = await deliver(other.token);
    expect(res.status).toBe(404);
    expect(await statusOf()).toBe("paid");
  });

  test("une commande pas encore payée, ou déjà livrée : 409", async () => {
    await sql`UPDATE orders SET status = 'pending' WHERE id = ${orderId}`;
    const pending = await deliver(courier.token);
    expect(pending.status).toBe(409);
    expect(pending.body.error.code).toBe("INVALID_STATUS_TRANSITION");
    expect(await statusOf()).toBe("pending");

    await sql`UPDATE orders SET status = 'delivered' WHERE id = ${orderId}`;
    const delivered = await deliver(courier.token);
    expect(delivered.status).toBe(409);
    expect(delivered.body.error.code).toBe("INVALID_STATUS_TRANSITION");
    expect(delivered.body.error.message).toContain("statut actuel : delivered");
    expect(await statusOf()).toBe("delivered");
  });

  test("un statut qui n'existe pas : 422 avant le handler, statut inchangé", async () => {
    const res = await deliver(courier.token, orderId, "cancelled");
    expect(res.status).toBe(422);
    expect(res.body.error.details[0].field).toBe("status");
    expect(await statusOf()).toBe("paid");
  });

  test("l'admin ne livre pas : 403, statut inchangé", async () => {
    const admin = await makeUser("admin");
    const res = await deliver(admin.token);
    expect(res.status).toBe(403);
    expect(await statusOf()).toBe("paid");
  });
});

describe("x-roles mal écrit dans le contrat (revue de la PR #18)", () => {
  test("une faute de frappe ou une valeur seule : refus au démarrage", () => {
    expect(checkRoles("op", ["client", "admin"])).toEqual(["client", "admin"]);
    expect(checkRoles("op", undefined)).toEqual([]);
    expect(() => checkRoles("op", ["client", "admn"])).toThrow("x-roles");
    expect(() => checkRoles("op", "admin")).toThrow("x-roles");
  });
});
