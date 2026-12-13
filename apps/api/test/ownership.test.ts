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
