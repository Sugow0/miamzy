import { beforeEach, describe, expect, test } from "bun:test";
import { decode } from "hono/jwt";
import { client, isErrorShape, resetDb, sql } from "./helpers";

const PASSWORD = "un mot de passe assez long";
const EMAIL = "nina@example.test";
const call = client();

const login = (email: string, password: string) =>
  call("/v1/tokens", { token: null, json: { email, password } });

beforeEach(async () => {
  await resetDb();
  await call("/v1/users", {
    token: null,
    json: {
      email: EMAIL,
      password: PASSWORD,
      firstName: "Nina",
      phone: "+33600000001",
    },
  });
});

describe("connexion (bloc 2, étape 2)", () => {
  test("bons identifiants : 201 et un jeton qui ouvre les routes privées", async () => {
    const res = await login(EMAIL, PASSWORD);
    expect(res.status).toBe(201);
    expect(res.body.tokenType).toBe("Bearer");
    expect(res.body.expiresIn).toBeLessThanOrEqual(900);

    const orders = await call("/v1/orders", { token: res.body.accessToken });
    expect(orders.status).toBe(200);
  });

  test("le jeton ne contient que sub, role, iat, exp : aucune donnée personnelle", async () => {
    const res = await login(EMAIL, PASSWORD);
    const { header, payload } = decode(res.body.accessToken);
    expect(header.alg).toBe("HS256");
    expect(Object.keys(payload).sort()).toEqual(["exp", "iat", "role", "sub"]);
    expect(payload.role).toBe("client");
    const [user] =
      await sql`SELECT id, phone FROM users WHERE email = ${EMAIL}`;
    expect(payload.sub).toBe(user.id);
    expect(
      (payload.exp as number) - (payload.iat as number),
    ).toBeLessThanOrEqual(900);

    // Le contenu d'un JWT se lit sans clé : on y cherche les données sensibles.
    const readable = JSON.stringify(payload);
    for (const secret of [EMAIL, user.phone, PASSWORD, "$argon2id$"]) {
      expect(readable).not.toContain(secret);
    }
  });

  test("mauvais mot de passe et compte inconnu : 401, même corps au caractère près", async () => {
    const wrongPassword = await login(EMAIL, "pas le bon mot de passe");
    const unknownAccount = await login("personne@example.test", PASSWORD);
    expect(wrongPassword.status).toBe(401);
    expect(unknownAccount.status).toBe(401);
    expect(isErrorShape(wrongPassword.body)).toBe(true);
    expect(wrongPassword.body.error.code).toBe("INVALID_CREDENTIALS");
    expect(unknownAccount.text).toBe(wrongPassword.text);
  });

  test("un compte au hash illisible (seed) : 401, jamais 500", async () => {
    await sql`
      INSERT INTO users (first_name, email, phone, password_hash)
      VALUES ('Seed', 'seed@example.test', '+33600000009', '$seed$not-a-real-hash$x')`;
    const res = await login("seed@example.test", "n'importe quoi de long");
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("INVALID_CREDENTIALS");
  });

  test("le rôle du jeton est celui de la base (livreur)", async () => {
    await sql`UPDATE users SET role = 'courier' WHERE email = ${EMAIL}`;
    const res = await login(EMAIL, PASSWORD);
    expect(decode(res.body.accessToken).payload.role).toBe("courier");
  });
});
