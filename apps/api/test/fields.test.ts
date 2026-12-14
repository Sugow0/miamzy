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

const call = client();
let w: World;

const userRow = async (id: string) => {
  const [row] =
    await sql`SELECT first_name, phone, role, email FROM users WHERE id = ${id}`;
  return row;
};

beforeEach(async () => {
  await resetDb();
  w = await makeWorld();
});

describe("modifier son profil : seuls les champs prévus (bloc 2, étape 7)", () => {
  test("prénom et téléphone se modifient : 200 et la base suit", async () => {
    const res = await call(`/v1/users/${w.userId}`, {
      method: "PATCH",
      json: { firstName: "Léana", phone: "+33699887766" },
    });
    expect(res.status).toBe(200);
    expect(res.body.firstName).toBe("Léana");
    const row = await userRow(w.userId);
    expect(row.first_name).toBe("Léana");
    expect(row.phone).toBe("+33699887766");
  });

  test("un seul champ envoyé : lui seul change", async () => {
    const before = await userRow(w.userId);
    const res = await call(`/v1/users/${w.userId}`, {
      method: "PATCH",
      json: { firstName: "Léonie" },
    });
    expect(res.status).toBe(200);
    const afterName = await userRow(w.userId);
    expect(afterName.first_name).toBe("Léonie");
    expect(afterName.phone).toBe(before.phone);

    const phone = await call(`/v1/users/${w.userId}`, {
      method: "PATCH",
      json: { phone: "+33711223344" },
    });
    expect(phone.status).toBe(200);
    const afterPhone = await userRow(w.userId);
    expect(afterPhone.phone).toBe("+33711223344");
    expect(afterPhone.first_name).toBe("Léonie");
  });

  test('"role": "admin" : 422 sur le champ role, le rôle ne change pas, ni le prénom envoyé avec', async () => {
    const res = await call(`/v1/users/${w.userId}`, {
      method: "PATCH",
      json: { firstName: "Pirate", role: "admin" },
    });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("VALIDATION_FAILED");
    expect(res.body.error.details).toContainEqual({
      field: "role",
      issue: "champ inconnu",
    });
    const row = await userRow(w.userId);
    expect(row.role).toBe("client");
    expect(row.first_name).toBe("Léa");
  });

  test.each([
    ["email", "pirate@example.test"],
    ["password", "un-mot-de-passe-tout-neuf"],
    ["id", "0193c0de-0000-7000-8000-000000000000"],
    ["createdAt", "2020-01-01T00:00:00Z"],
  ])("%s ne se modifie pas par cette route : 422", async (field, value) => {
    const before = await userRow(w.userId);
    const res = await call(`/v1/users/${w.userId}`, {
      method: "PATCH",
      json: { [field]: value },
    });
    expect(res.status).toBe(422);
    expect(res.body.error.details[0].field).toBe(field);
    expect(await userRow(w.userId)).toEqual(before);
  });

  test("corps vide : 422, au moins un champ requis", async () => {
    const res = await call(`/v1/users/${w.userId}`, {
      method: "PATCH",
      json: {},
    });
    expect(res.status).toBe(422);
    expect(res.body.error.details[0].issue).toBe("au moins 1 champ requis");
  });

  test("le profil d'un autre : 404, et il n'est pas modifié (admin compris)", async () => {
    const admin = await makeUser("admin", "Admin");
    for (const token of [undefined, admin.token]) {
      const other = await makeUser("client", "Victime");
      const res = await call(`/v1/users/${other.id}`, {
        method: "PATCH",
        token,
        json: { firstName: "Pirate" },
      });
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe("USER_NOT_FOUND");
      expect((await userRow(other.id)).first_name).toBe("Victime");
    }
  });

  test("un livreur modifie son propre profil : 200", async () => {
    const courier = await makeUser("courier", "Lou");
    const res = await call(`/v1/users/${courier.id}`, {
      method: "PATCH",
      token: courier.token,
      json: { firstName: "Louise" },
    });
    expect(res.status).toBe(200);
    expect((await userRow(courier.id)).role).toBe("courier");
  });
});

describe("des valeurs permises, champ par champ (bloc 2, étape 7)", () => {
  const ordersCount = async () =>
    Number((await sql`SELECT count(*) AS n FROM orders`)[0].n);

  test.each([
    ["négative", -1, "doit être supérieur ou égal à 1"],
    ["nulle", 0, "doit être supérieur ou égal à 1"],
    ["trop grande", 100, "doit être inférieur ou égal à 99"],
    ["décimale", 1.5, "doit être un nombre entier"],
    ["en texte", "2", "doit être un nombre entier"],
  ])(
    "quantité %s : 422 et aucune commande créée",
    async (_, quantity, issue) => {
      const res = await createOrder(call, w, {
        items: [{ dishId: w.dishA.id, quantity: quantity as number }],
      });
      expect(res.status).toBe(422);
      expect(res.body.error.details).toContainEqual({
        field: "items.0.quantity",
        issue,
      });
      expect(await ordersCount()).toBe(0);
    },
  );

  test("50 lignes : acceptée ; 51 lignes : 422", async () => {
    const dishes = await sql`
      INSERT INTO dishes (restaurant_id, name, price_cents)
      SELECT ${w.restaurantId}, 'Plat ' || n, 100 FROM generate_series(1, 51) AS n
      RETURNING id`;
    const items = dishes.map((d: { id: string }) => ({
      dishId: d.id,
      quantity: 1,
    }));

    const tooMany = await createOrder(call, w, { items });
    expect(tooMany.status).toBe(422);
    expect(tooMany.body.error.details).toContainEqual({
      field: "items",
      issue: "au plus 50 éléments autorisés",
    });
    expect(await ordersCount()).toBe(0);

    const fifty = await createOrder(call, w, { items: items.slice(0, 50) });
    expect(fifty.status).toBe(201);
    expect(fifty.body.totalCents).toBe(50 * 100);
  });

  test("un statut de commande qui n'existe pas : 422, statut inchangé", async () => {
    const order = await createOrder(call, w);
    const courier = await makeUser("courier", "Lou");
    await sql`UPDATE orders SET courier_id = ${courier.id}, status = 'paid' WHERE id = ${order.body.id}`;

    const res = await call(`/v1/orders/${order.body.id}`, {
      method: "PATCH",
      token: courier.token,
      json: { status: "teleported" },
    });
    expect(res.status).toBe(422);
    expect(res.body.error.details).toContainEqual({
      field: "status",
      issue: "valeur autorisée : delivered",
    });
    const [row] =
      await sql`SELECT status FROM orders WHERE id = ${order.body.id}`;
    expect(row.status).toBe("paid");
  });

  test.each([
    ["moyen de paiement inconnu", { method: "cash" }, "method"],
    ["moyen de paiement en majuscules", { method: "CARD" }, "method"],
  ])("paiement, %s : 422", async (_, json, field) => {
    const order = await createOrder(call, w);
    const res = await call(`/v1/orders/${order.body.id}/payments`, {
      json,
      headers: { "idempotency-key": "cle-valeurs-0001" },
    });
    expect(res.status).toBe(422);
    expect(res.body.error.details[0].field).toBe(field);
  });

  test.each([
    ["code promo en minuscules", { promoCode: "bienvenue10" }, "promoCode"],
    [
      "restaurant qui n'est pas un UUID",
      { restaurantId: "1 OR 1=1" },
      "restaurantId",
    ],
    ["aucune ligne", { items: [] }, "items"],
  ])("commande, %s : 422", async (_, override, field) => {
    const res = await call("/v1/orders", {
      json: {
        restaurantId: w.restaurantId,
        items: [{ dishId: w.dishA.id, quantity: 1 }],
        ...override,
      },
    });
    expect(res.status).toBe(422);
    expect(res.body.error.details[0].field).toBe(field);
  });

  test.each([
    ["prénom vide", { firstName: "" }],
    ["prénom fait d'espaces", { firstName: "   " }],
    ["prénom de 51 caractères", { firstName: "a".repeat(51) }],
    ["prénom avec un caractère NUL", { firstName: "Léa\u0000" }],
    ["téléphone hors format E.164", { phone: "0611223344" }],
  ])("profil, %s : 422 et profil inchangé", async (_, json) => {
    const [before] =
      await sql`SELECT first_name, phone FROM users WHERE id = ${w.userId}`;
    const res = await call(`/v1/users/${w.userId}`, { method: "PATCH", json });
    expect(res.status).toBe(422);
    const [after] =
      await sql`SELECT first_name, phone FROM users WHERE id = ${w.userId}`;
    expect(after).toEqual(before);
  });
});

describe("ce que le serveur calcule et ne reçoit jamais (bloc 2, étape 7)", () => {
  const ordersCount = async () =>
    Number((await sql`SELECT count(*) AS n FROM orders`)[0].n);

  test.each([
    ["son propre prix", { price: 0 }, "price"],
    ["son propre total", { totalCents: 1 }, "totalCents"],
    ["sa propre remise", { discountCents: 2450 }, "discountCents"],
    ["son propre statut", { status: "paid" }, "status"],
    [
      "un autre client",
      { userId: "0193c0de-0000-7000-8000-000000000000" },
      "userId",
    ],
    ["sa propre devise", { currency: "XOF" }, "currency"],
  ])("commande avec %s : 422 et rien n'est créé", async (_, extra, field) => {
    const res = await call("/v1/orders", {
      json: {
        restaurantId: w.restaurantId,
        items: [{ dishId: w.dishA.id, quantity: 2 }],
        ...extra,
      },
    });
    expect(res.status).toBe(422);
    expect(res.body.error.details).toContainEqual({
      field,
      issue: "champ inconnu",
    });
    expect(await ordersCount()).toBe(0);
  });

  test("un prix unitaire glissé dans une ligne : 422", async () => {
    const res = await createOrder(call, w, {
      items: [{ dishId: w.dishA.id, quantity: 2, unitPriceCents: 1 } as never],
    });
    expect(res.status).toBe(422);
    expect(res.body.error.details[0].field).toBe("items.0.unitPriceCents");
    expect(await ordersCount()).toBe(0);
  });

  test("le total vient des prix en base, au moment de la commande", async () => {
    const res = await createOrder(call, w); // 2 × 10,00 € + 1 × 4,50 €
    expect(res.status).toBe(201);
    expect(res.body.totalCents).toBe(2 * 1000 + 450);
    expect(res.body.status).toBe("pending");
    expect(res.body.userId).toBe(w.userId);
    expect(
      res.body.items.map((i: { unitPriceCents: number }) => i.unitPriceCents),
    ).toEqual([1000, 450]);

    // Le restaurant change ses prix ensuite : la commande garde ceux du moment.
    await sql`UPDATE dishes SET price_cents = 1 WHERE restaurant_id = ${w.restaurantId}`;
    const again = await call(`/v1/orders/${res.body.id}`);
    expect(again.body.totalCents).toBe(2450);
  });

  test("le montant payé est celui de la commande, jamais celui du client", async () => {
    const order = await createOrder(call, w);
    const refused = await call(`/v1/orders/${order.body.id}/payments`, {
      json: { method: "card", amountCents: 1 },
      headers: { "idempotency-key": "cle-montant-0001" },
    });
    expect(refused.status).toBe(422);
    expect(refused.body.error.details[0].field).toBe("amountCents");

    const paid = await call(`/v1/orders/${order.body.id}/payments`, {
      json: { method: "card" },
      headers: { "idempotency-key": "cle-montant-0002" },
    });
    expect(paid.status).toBe(201);
    expect(paid.body.amountCents).toBe(order.body.totalCents);
  });
});
