import { beforeEach, describe, expect, test } from "bun:test";
import {
  client,
  createOrder,
  makeUser,
  makeWorld,
  resetDb,
  sql,
  type World,
} from "./helpers";

// Étape 4 du bloc 2 : un client ne voit que ce qui est à lui.
// Léa (makeWorld) et Bob ont chacun des commandes dans le même restaurant.

let w: World;
let bob: { id: string; token: string };
const call = client();

beforeEach(async () => {
  await resetDb();
  w = await makeWorld();
  bob = await makeUser("client", "Bob");
  await createOrder(call, w);
  await createOrder(call, w);
  await createOrder(call, w, { token: bob.token });
});

describe("l'identité vient du jeton (bloc 2, étape 4)", () => {
  test("la liste ne contient que les commandes du client connecté", async () => {
    const lea = await call("/v1/orders");
    expect(lea.body.data).toHaveLength(2);
    expect(
      lea.body.data.every((o: { userId: string }) => o.userId === w.userId),
    ).toBe(true);

    const bobs = await call("/v1/orders", { token: bob.token });
    expect(bobs.body.data).toHaveLength(1);
    expect(bobs.body.data[0].userId).toBe(bob.id);
  });

  test("le filtre ?userId= d'un autre n'ouvre rien : il n'existe plus", async () => {
    const res = await call(`/v1/orders?userId=${bob.id}`);
    expect(res.status).toBe(200);
    expect(
      res.body.data.map((o: { userId: string }) => o.userId),
    ).not.toContain(bob.id);
  });
});

describe("ce que voient un livreur et un admin (bloc 2, étape 4)", () => {
  test("le livreur ne voit que les commandes qu'il livre", async () => {
    const courier = await makeUser("courier", "Karim");
    const [leaOrder] = await sql`
      SELECT id FROM orders WHERE user_id = ${w.userId} ORDER BY id LIMIT 1`;
    const [bobOrder] =
      await sql`SELECT id FROM orders WHERE user_id = ${bob.id}`;
    await sql`UPDATE orders SET courier_id = ${courier.id} WHERE id = ${leaOrder.id}`;

    const list = await call("/v1/orders", { token: courier.token });
    expect(list.body.data.map((o: { id: string }) => o.id)).toEqual([
      leaOrder.id,
    ]);
    expect(
      (await call(`/v1/orders/${leaOrder.id}`, { token: courier.token }))
        .status,
    ).toBe(200);
    expect(
      (await call(`/v1/orders/${bobOrder.id}`, { token: courier.token }))
        .status,
    ).toBe(404);
  });

  test("l'admin lit n'importe quelle commande, mais sa liste reste la sienne", async () => {
    const admin = await makeUser("admin", "Sonia");
    const [bobOrder] =
      await sql`SELECT id FROM orders WHERE user_id = ${bob.id}`;
    const one = await call(`/v1/orders/${bobOrder.id}`, { token: admin.token });
    expect(one.status).toBe(200);
    expect(one.body.userId).toBe(bob.id);

    const list = await call("/v1/orders", { token: admin.token });
    expect(list.body.data).toHaveLength(0);
  });
});

describe("la ressource d'un autre : 404, comme si elle n'existait pas (bloc 2, étape 4)", () => {
  const UNKNOWN = "01a27151-3ccd-7bd8-aa36-a9f2f99f6683";

  test("la commande d'un autre : même 404, même corps qu'une commande inexistante", async () => {
    const [bobOrder] =
      await sql`SELECT id FROM orders WHERE user_id = ${bob.id}`;
    const other = await call(`/v1/orders/${bobOrder.id}`);
    const missing = await call(`/v1/orders/${UNKNOWN}`);
    expect(other.status).toBe(404);
    expect(other.text).toBe(missing.text);
    expect(other.text).not.toContain(bob.id);
  });

  test("le profil d'un autre : même 404, même corps qu'un compte inexistant", async () => {
    const other = await call(`/v1/users/${bob.id}`);
    const missing = await call(`/v1/users/${UNKNOWN}`);
    expect(other.status).toBe(404);
    expect(other.text).toBe(missing.text);
    expect(other.text).not.toContain("Bob");
    // Témoin : son propre profil est bien lisible.
    expect((await call(`/v1/users/${w.userId}`)).status).toBe(200);
  });

  test("payer la commande d'un autre : 404, aucun paiement écrit, commande toujours en attente", async () => {
    const [bobOrder] =
      await sql`SELECT id FROM orders WHERE user_id = ${bob.id}`;
    const res = await call(`/v1/orders/${bobOrder.id}/payments`, {
      json: { method: "card" },
      headers: { "idempotency-key": "cle-autre-commande-01" },
    });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("ORDER_NOT_FOUND");
    const [{ n }] =
      await sql`SELECT count(*)::int AS n FROM payments WHERE order_id = ${bobOrder.id}`;
    expect(n).toBe(0);
    const [order] =
      await sql`SELECT status FROM orders WHERE id = ${bobOrder.id}`;
    expect(order.status).toBe("pending");

    // Témoin : Bob, lui, peut la payer.
    const own = await call(`/v1/orders/${bobOrder.id}/payments`, {
      token: bob.token,
      json: { method: "card" },
      headers: { "idempotency-key": "cle-autre-commande-02" },
    });
    expect(own.status).toBe(201);
  });

  test("l'admin lit le profil de n'importe qui", async () => {
    const admin = await makeUser("admin", "Sonia");
    const res = await call(`/v1/users/${bob.id}`, { token: admin.token });
    expect(res.status).toBe(200);
    expect(res.body.firstName).toBe("Bob");
  });
});
