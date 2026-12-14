import type { SQL } from "bun";
import { Hono } from "hono";
import type { components } from "../api";
import { type AuthConfig, signAccessToken } from "../auth";
import { checkCredentials } from "../credentials";
import { ApiError } from "../errors";
import { type Env, publicOperation, readBody } from "../http";
import type { LoginGuard } from "../login-guard";
import { clientKey } from "../rate-limit";

type Token = components["schemas"]["Token"];
type CreateTokenRequest = components["schemas"]["CreateTokenRequest"];

const invalidCredentials = () =>
  new ApiError(401, "INVALID_CREDENTIALS", "E-mail ou mot de passe incorrect.");

export function tokensRoutes(
  sql: SQL,
  auth: AuthConfig,
  guard: LoginGuard,
  trustProxy: boolean,
) {
  const app = new Hono<Env>();

  app.post(
    "/",
    // Publique par intention : c'est ici qu'on obtient un jeton.
    publicOperation("createToken", async (c) => {
      const body = await readBody<CreateTokenRequest>(c, "createToken");
      // Garde anti force brute, hash leurre et journal : src/credentials.ts,
      // partagé avec la page d'autorisation (bloc 2, étape 12, D41).
      const user = await checkCredentials(sql, guard, {
        email: body.email,
        password: body.password,
        ip: clientKey(c, trustProxy),
      });
      // Même erreur, même corps, compte inconnu ou mauvais mot de passe.
      if (!user) throw invalidCredentials();

      // Le jeton ne contient que l'identité, le rôle et les dates (D18) :
      // il est lisible par quiconque l'intercepte.
      const token: Token = {
        accessToken: await signAccessToken(
          { userId: user.id, role: user.role },
          auth,
        ),
        tokenType: "Bearer",
        expiresIn: auth.ttlSeconds,
      };
      return c.json(token, 201);
    }),
  );

  return app;
}
