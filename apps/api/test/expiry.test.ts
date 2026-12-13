import { beforeEach, describe, expect, test } from "bun:test";
import { MAX_TTL_SECONDS, signAccessToken } from "../src/auth";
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
