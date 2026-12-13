// Jetons d'accès (bloc 2, étape 2, voir DECISIONS.md D17 à D19).
// JWT signé en HS256 avec hono/jwt : aucune dépendance à ajouter.

import type { MiddlewareHandler } from "hono";
import { sign, verify } from "hono/jwt";
import { JwtTokenExpired } from "hono/utils/jwt/types";
import { ApiError } from "./errors";

export const ROLES = ["client", "courier", "admin"] as const;
export type Role = (typeof ROLES)[number];

/** Qui fait la requête, tel que le jeton VÉRIFIÉ le dit. */
export type Auth = { userId: string; role: Role };

export type AuthConfig = { secret: string; ttlSeconds: number };

/** Durée de vie maximale d'un jeton d'accès : 15 minutes (énoncé, D19). */
export const MAX_TTL_SECONDS = 900;

// L'algorithme est fixé côté serveur, jamais lu dans le jeton : un jeton qui
// annonce `alg: none` ou un autre algorithme est refusé (étape 3).
const ALG = "HS256";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const unauthenticated = () =>
  new ApiError(
    401,
    "UNAUTHENTICATED",
    "Authentification requise : envoyez un jeton valide dans l'en-tête Authorization.",
  );

export const tokenExpired = () =>
  new ApiError(
    401,
    "TOKEN_EXPIRED",
    "Le jeton a expiré : reconnectez-vous (POST /v1/tokens).",
  );

export function signAccessToken(
  auth: Auth,
  config: AuthConfig,
  now = Math.floor(Date.now() / 1000),
): Promise<string> {
  return sign(
    {
      sub: auth.userId,
      role: auth.role,
      iat: now,
      exp: now + config.ttlSeconds,
    },
    config.secret,
    ALG,
  );
}

/** Vérifie la signature, l'algorithme et les dates, puis la forme du contenu. */
export async function verifyAccessToken(
  token: string,
  config: AuthConfig,
): Promise<Auth> {
  let payload: Record<string, unknown>;
  try {
    payload = await verify(token, config.secret, ALG);
  } catch (err) {
    // Seule l'expiration est dite au client : elle lui dit quoi faire (se
    // reconnecter) et n'aide pas à fabriquer un jeton. Tous les autres cas
    // (signature, format, algorithme) donnent la même réponse.
    if (err instanceof JwtTokenExpired) throw tokenExpired();
    throw unauthenticated();
  }
  const { sub, role } = payload;
  if (
    typeof sub !== "string" ||
    !UUID.test(sub) ||
    !ROLES.includes(role as Role)
  ) {
    throw unauthenticated();
  }
  return { userId: sub, role: role as Role };
}

/**
 * Lit le jeton s'il y en a un, sans rien refuser : c'est `operation()` qui
 * exige un jeton (privé par défaut) et `publicOperation()` qui s'en passe.
 */
export function authenticate(config: AuthConfig): MiddlewareHandler<{
  Variables: { auth?: Auth; authError?: ApiError };
}> {
  return async (c, next) => {
    const header = c.req.header("authorization");
    if (header) {
      const [scheme, token] = header.split(" ");
      try {
        if (scheme?.toLowerCase() !== "bearer" || !token)
          throw unauthenticated();
        c.set("auth", await verifyAccessToken(token, config));
      } catch (err) {
        if (!(err instanceof ApiError)) throw err;
        c.set("authError", err);
      }
    }
    await next();
  };
}
