import type { SQL } from "bun";
import { Hono } from "hono";
import { type AuthConfig, authenticate } from "./auth";
import { ApiError, errorBody } from "./errors";
import { contractGuard, type Env, undeclaredRouteGuard } from "./http";
import { createLoginGuard, type LoginGuardConfig } from "./login-guard";
import { grantIsActive } from "./oauth";
import { partnerIsActive } from "./partners";
import {
  createRateLimiter,
  type RateLimitConfig,
  rateLimit,
} from "./rate-limit";
import { adminRoutes } from "./routes/admin";
import { delegatedOrdersRoutes } from "./routes/delegated-orders";
import { grantsRoutes } from "./routes/grants";
import { oauthRoutes } from "./routes/oauth";
import { ordersRoutes } from "./routes/orders";
import { partnerOrdersRoutes } from "./routes/partner-orders";
import { paymentsRoutes } from "./routes/payments";
import { restaurantsRoutes } from "./routes/restaurants";
import { tokensRoutes } from "./routes/tokens";
import { usersRoutes } from "./routes/users";

const positive = (value: string | undefined, fallback: number) => {
  const n = Number(value);
  return value !== undefined && Number.isFinite(n) && n > 0 ? n : fallback;
};

export type AppOptions = {
  auth: AuthConfig;
  rateLimit?: Partial<RateLimitConfig>;
  /** Anti force brute de la connexion (D27). Les tests injectent une horloge. */
  loginGuard?: Partial<LoginGuardConfig>;
};

export function createApp(sql: SQL, options: AppOptions) {
  const app = new Hono<Env>();

  // Premier maillon : une requête refusée ne va jamais jusqu'à la base.
  const limit: RateLimitConfig = {
    capacity: positive(process.env.RATE_LIMIT_CAPACITY, 60),
    refillPerSec: positive(process.env.RATE_LIMIT_REFILL_PER_SEC, 1),
    trustProxy: process.env.TRUST_PROXY === "true",
    ...options.rateLimit,
  };
  app.use(rateLimit(createRateLimiter(limit), limit.trustProxy));

  if (process.env.VALIDATE_RESPONSES === "true") app.use(contractGuard);

  // Privé par défaut : le jeton est lu ici, exigé par operation() sur chaque
  // route privée. Une route sans déclaration ne renvoie jamais de succès.
  app.use(undeclaredRouteGuard);
  app.use(
    authenticate(options.auth, {
      partnerIsActive: (partnerId) => partnerIsActive(sql, partnerId),
      grantIsActive: (grantId, userId) => grantIsActive(sql, grantId, userId),
    }),
  );

  app.route("/v1/orders", ordersRoutes(sql));
  app.route("/v1/orders", paymentsRoutes(sql));
  app.route("/v1/users", usersRoutes(sql));
  app.route("/v1/users", delegatedOrdersRoutes(sql));
  app.route("/v1/users", grantsRoutes(sql));
  app.route("/v1/admin", adminRoutes(sql));
  app.route("/v1/restaurants", restaurantsRoutes(sql));
  app.route("/v1/restaurants", partnerOrdersRoutes(sql));
  // UN seul garde anti force brute pour les deux portes qui vérifient un mot de
  // passe (connexion, page d'autorisation, D41) : leurs échecs s'additionnent.
  const loginGuard = createLoginGuard(options.loginGuard);
  app.route(
    "/v1/tokens",
    tokensRoutes(sql, options.auth, loginGuard, limit.trustProxy),
  );
  app.route(
    "/v1/oauth",
    oauthRoutes(sql, options.auth, loginGuard, limit.trustProxy),
  );

  app.notFound((c) =>
    c.json(errorBody("ROUTE_NOT_FOUND", "Cette route n'existe pas."), 404),
  );

  app.onError((err, c) => {
    if (err instanceof ApiError) {
      for (const [name, value] of Object.entries(err.headers))
        c.header(name, value);
      return c.json(errorBody(err.code, err.message, err.details), err.status);
    }
    // Jamais de détail interne côté client : le message reste générique.
    console.error(err);
    return c.json(
      errorBody("INTERNAL_ERROR", "Erreur interne. Réessayez plus tard."),
      500,
    );
  });

  return app;
}
