import { beforeEach, describe, expect, test } from "bun:test";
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
