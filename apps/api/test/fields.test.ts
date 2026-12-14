import { beforeEach, describe, expect, test } from "bun:test";
import {
  client,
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

  test("un seul champ envoyé : l'autre ne change pas", async () => {
    const before = await userRow(w.userId);
    const res = await call(`/v1/users/${w.userId}`, {
      method: "PATCH",
      json: { firstName: "Léonie" },
    });
    expect(res.status).toBe(200);
    expect((await userRow(w.userId)).phone).toBe(before.phone);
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

  test("corps vide : 422, au moins un champ à modifier", async () => {
    const res = await call(`/v1/users/${w.userId}`, {
      method: "PATCH",
      json: {},
    });
    expect(res.status).toBe(422);
    expect(res.body.error.details[0].issue).toBe(
      "au moins un champ à modifier",
    );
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
