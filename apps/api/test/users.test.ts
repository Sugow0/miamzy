import { beforeEach, describe, expect, test } from "bun:test";
import { client, isErrorShape, resetDb, sql } from "./helpers";

const PASSWORD = "un mot de passe assez long";
const signUp = (overrides: Record<string, unknown> = {}) =>
  client()("/v1/users", {
    json: {
      email: "nina@example.test",
      password: PASSWORD,
      firstName: "Nina",
      phone: "+33600000001",
      ...overrides,
    },
  });

beforeEach(resetDb);

describe("inscription (bloc 2, étape 1)", () => {
  test("crée un compte client et ne renvoie que le profil public", async () => {
    const res = await signUp();
    expect(res.status).toBe(201);
    expect(Object.keys(res.body).sort()).toEqual([
      "createdAt",
      "firstName",
      "id",
    ]);
    expect(res.headers.get("location")).toBe(`/v1/users/${res.body.id}`);
    // Le mot de passe n'apparaît nulle part dans la réponse.
    expect(res.text).not.toContain(PASSWORD);

    const [row] =
      await sql`SELECT role, email FROM users WHERE id = ${res.body.id}`;
    expect(row.role).toBe("client");
    expect(row.email).toBe("nina@example.test");
  });

  test("en base, le mot de passe est un hash Argon2id, jamais le texte", async () => {
    const res = await signUp();
    const [row] =
      await sql`SELECT password_hash FROM users WHERE id = ${res.body.id}`;
    expect(row.password_hash).toStartWith("$argon2id$");
    expect(row.password_hash).not.toContain(PASSWORD);
    expect(await Bun.password.verify(PASSWORD, row.password_hash)).toBe(true);
  });

  test("envoyer role admin : 422 et aucun compte créé", async () => {
    const res = await signUp({ role: "admin" });
    expect(res.status).toBe(422);
    expect(isErrorShape(res.body)).toBe(true);
    expect(res.body.error.details).toContainEqual({
      field: "role",
      issue: "champ inconnu",
    });
    const [{ n }] = await sql`SELECT count(*)::int AS n FROM users`;
    expect(n).toBe(0);
  });

  test("mot de passe de moins de 12 caractères : 422, aucun compte", async () => {
    const res = await signUp({ password: "court" });
    expect(res.status).toBe(422);
    expect(res.body.error.details[0].field).toBe("password");
    const [{ n }] = await sql`SELECT count(*)::int AS n FROM users`;
    expect(n).toBe(0);
  });

  test("e-mail déjà utilisé (casse ignorée) : 409, un seul compte", async () => {
    expect((await signUp()).status).toBe(201);
    const again = await signUp({ email: "NINA@example.test" });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("EMAIL_TAKEN");
    const [{ n }] = await sql`SELECT count(*)::int AS n FROM users`;
    expect(n).toBe(1);
  });
});

describe("inscription : entrées piégées (revue de la PR #14)", () => {
  test("un prénom avec un caractère NUL : 422, jamais 500, aucun compte", async () => {
    const res = await signUp({ firstName: "Ni\u0000na" });
    expect(res.status).toBe(422);
    expect(res.body.error.details[0].field).toBe("firstName");
    const [{ n }] = await sql`SELECT count(*)::int AS n FROM users`;
    expect(n).toBe(0);
  });

  test("un prénom fait seulement d'espaces : 422", async () => {
    const res = await signUp({ firstName: "   " });
    expect(res.status).toBe(422);
  });

  test("la base refuse une adresse e-mail en majuscules, même hors de l'API", async () => {
    const insert = async () =>
      sql`INSERT INTO users (first_name, email, phone, password_hash)
          VALUES ('Seed', 'Nina@Example.test', '+33600000002', 'x')`;
    await expect(insert()).rejects.toThrow(/users_email_lowercase/);
  });
});
