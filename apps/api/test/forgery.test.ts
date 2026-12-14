import { beforeEach, describe, expect, test } from "bun:test";
import { sign } from "hono/jwt";
import {
  client,
  makeWorld,
  resetDb,
  sql,
  TEST_AUTH,
  tokenFor,
  type World,
} from "./helpers";

// Incident 3 du cours rejoué contre notre API : un attaquant fabrique ou modifie
// un jeton à la main (comme sur jwt.io) pour changer d'identité ou de rôle.

const b64url = (value: object) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
const decodePart = (part: string) =>
  JSON.parse(Buffer.from(part, "base64url").toString());
const now = () => Math.floor(Date.now() / 1000);

let w: World;
beforeEach(async () => {
  await resetDb();
  w = await makeWorld();
});

const call = client();

describe("un jeton qu'on ne peut pas modifier (bloc 2, étape 3)", () => {
  test("rôle changé à la main (client → admin), signature d'origine : 401", async () => {
    const [header, payload, signature] = (await tokenFor(w.userId)).split(".");
    const forged = [
      header,
      b64url({ ...decodePart(payload as string), role: "admin" }),
      signature,
    ].join(".");

    const res = await call("/v1/orders", { token: forged });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("UNAUTHENTICATED");
  });

  test("identité changée à la main (sub d'un autre compte) : 401", async () => {
    const [victim] = await sql`
      INSERT INTO users (first_name, email, phone, password_hash)
      VALUES ('Victime', 'victime@example.test', '+33600000004', 'x') RETURNING id`;
    const [header, payload, signature] = (await tokenFor(w.userId)).split(".");
    const forged = [
      header,
      b64url({ ...decodePart(payload as string), sub: victim.id }),
      signature,
    ].join(".");

    const res = await call(`/v1/users/${victim.id}`, { token: forged });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("UNAUTHENTICATED");
  });

  test("jeton bien formé mais signé avec une autre clé : 401", async () => {
    const forged = await sign(
      { sub: w.userId, role: "admin", iat: now(), exp: now() + 600 },
      "une-autre-cle-que-celle-du-serveur-0123456789",
      "HS256",
    );
    const res = await call("/v1/orders", { token: forged });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("UNAUTHENTICATED");
  });

  test('jeton non signé, en-tête alg "none" : 401', async () => {
    const payload = b64url({
      sub: w.userId,
      role: "admin",
      iat: now(),
      exp: now() + 600,
    });
    for (const alg of ["none", "None", "NONE"]) {
      const unsigned = `${b64url({ alg, typ: "JWT" })}.${payload}.`;
      const res = await call("/v1/orders", { token: unsigned });
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe("UNAUTHENTICATED");
    }
  });

  test("jeton dont on a retiré la signature (en-tête HS256 gardé) : 401", async () => {
    const [header, payload] = (await tokenFor(w.userId)).split(".");
    for (const stripped of [`${header}.${payload}.`, `${header}.${payload}`]) {
      const res = await call("/v1/orders", { token: stripped });
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe("UNAUTHENTICATED");
    }
  });

  test("jeton signé avec la bonne clé mais un autre algorithme (HS512) : 401", async () => {
    const otherAlg = await sign(
      { sub: w.userId, role: "admin", iat: now(), exp: now() + 600 },
      TEST_AUTH.secret,
      "HS512",
    );
    const res = await call("/v1/orders", { token: otherAlg });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("UNAUTHENTICATED");
  });

  test("témoin : le même contenu (rôle admin compris) signé avec la bonne clé est accepté", async () => {
    // Même contenu que les faux jetons ci-dessus : si leur 401 venait du rôle
    // admin et non de la signature, ce témoin tomberait aussi.
    const genuine = await sign(
      { sub: w.userId, role: "admin", iat: now(), exp: now() + 600 },
      TEST_AUTH.secret,
      "HS256",
    );
    expect((await call("/v1/orders", { token: genuine })).status).toBe(200);
  });
});
