import { beforeEach, describe, expect, test } from "bun:test";
import { sign } from "hono/jwt";
import { MAX_TTL_SECONDS, parseTtlSeconds, signAccessToken } from "../src/auth";
import { client, makeWorld, resetDb, TEST_AUTH, type World } from "./helpers";

let w: World;
beforeEach(async () => {
  await resetDb();
  w = await makeWorld();
});

const call = client();
const now = () => Math.floor(Date.now() / 1000);

describe("durée de vie du jeton (bloc 2, étape 2)", () => {
  test("un jeton expiré : 401 TOKEN_EXPIRED, qui dit de se reconnecter", async () => {
    // Émis il y a 16 minutes avec une durée de 15 minutes : expiré depuis 60 s.
    const expired = await signAccessToken(
      { userId: w.userId, role: "client" },
      TEST_AUTH,
      now() - 960,
    );
    const res = await call("/v1/orders", { token: expired });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("TOKEN_EXPIRED");
    expect(res.body.error.message).toContain("reconnectez-vous");
  });

  test("témoin : le même jeton encore dans sa durée de vie est accepté", async () => {
    const fresh = await signAccessToken(
      { userId: w.userId, role: "client" },
      TEST_AUTH,
      now() - 840,
    );
    const res = await call("/v1/orders", { token: fresh });
    expect(res.status).toBe(200);
  });

  test("le plafond est de 15 minutes", () => {
    expect(MAX_TTL_SECONDS).toBe(900);
  });
});

describe("expiration : cas piégés (revue de la PR #15)", () => {
  test("un jeton forgé ET expiré : UNAUTHENTICATED, jamais « reconnectez-vous »", async () => {
    // hono contrôle `exp` avant la signature : sans précaution, ce faux jeton
    // recevrait TOKEN_EXPIRED comme un vrai jeton périmé.
    const forged = await sign(
      { sub: w.userId, role: "admin", iat: now() - 960, exp: now() - 60 },
      "une-autre-cle-que-celle-du-serveur-0123456789",
      "HS256",
    );
    const res = await call("/v1/orders", { token: forged });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("UNAUTHENTICATED");
  });

  test("un jeton bien signé mais sans `exp` : 401, il ne vaut pas pour toujours", async () => {
    const eternal = await sign(
      { sub: w.userId, role: "client", iat: now() },
      TEST_AUTH.secret,
      "HS256",
    );
    const res = await call("/v1/orders", { token: eternal });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("UNAUTHENTICATED");
  });

  test("JWT_TTL_SECONDS : 900 par défaut, tout ce qui sort de 1 à 900 est refusé", () => {
    expect(parseTtlSeconds(undefined)).toBe(900);
    expect(parseTtlSeconds("2")).toBe(2);
    expect(parseTtlSeconds("900")).toBe(900);
    for (const bad of ["0", "901", "86400", "abc", "", "1.5", "-5"]) {
      expect(() => parseTtlSeconds(bad)).toThrow("entier de 1 à 900");
    }
  });
});
