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

/**
 * Lit JWT_TTL_SECONDS : un entier de 1 à 900, 900 si absent. Toute autre valeur
 * lève une erreur et l'API ne démarre pas (D19). Extrait pour être testé.
 */
export function parseTtlSeconds(value: string | undefined): number {
  const ttl = value === undefined ? MAX_TTL_SECONDS : Number(value);
  if (
    value === "" ||
    !Number.isInteger(ttl) ||
    ttl < 1 ||
    ttl > MAX_TTL_SECONDS
  ) {
    throw new Error(
      `JWT_TTL_SECONDS doit être un entier de 1 à ${MAX_TTL_SECONDS}.`,
    );
  }
  return ttl;
}

/** Longueur minimale de la clé de signature : 32 caractères (bloc 2, étape 9, D35). */
export const MIN_SECRET_LENGTH = 32;

/**
 * Lit JWT_SECRET : absente ou de moins de 32 caractères, elle lève une erreur et
 * l'API ne démarre pas. Une clé courte se devine hors ligne, par essais, à partir
 * d'un seul jeton intercepté. La longueur ne prouve pas l'aléa : `bun run setup:env` génère
 * une clé de 32 octets aléatoires (64 caractères hexadécimaux). Extrait pour être testé.
 */
export function parseJwtSecret(value: string | undefined): string {
  if (!value) {
    throw new Error(
      "JWT_SECRET manquant (voir .env.example, ou bun run setup:env).",
    );
  }
  if (value.length < MIN_SECRET_LENGTH) {
    throw new Error(
      `JWT_SECRET trop courte : ${MIN_SECRET_LENGTH} caractères aléatoires au moins (bun run setup:env).`,
    );
  }
  return value;
}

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

/**
 * hono vérifie `exp` AVANT la signature : un jeton forgé et expiré lèverait
 * « expiré ». On ne dit « expiré » que si la signature est bonne, sinon un faux
 * jeton recevrait « reconnectez-vous » au lieu du refus générique (D20).
 */
async function isSigned(token: string, config: AuthConfig) {
  try {
    await verify(token, config.secret, { alg: ALG, exp: false });
    return true;
  } catch {
    return false;
  }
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
    if (err instanceof JwtTokenExpired && (await isSigned(token, config))) {
      throw tokenExpired();
    }
    throw unauthenticated();
  }
  const { sub, role, exp } = payload;
  if (
    // hono ne contrôle `exp` que s'il est présent : sans lui, un jeton
    // correctement signé serait valable pour toujours (D19).
    typeof exp !== "number" ||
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
      // « Bearer », un ou plusieurs espaces, le jeton, rien après (RFC 7235).
      const token = /^Bearer +(\S+)$/i.exec(header)?.[1];
      try {
        if (!token) throw unauthenticated();
        c.set("auth", await verifyAccessToken(token, config));
      } catch (err) {
        if (!(err instanceof ApiError)) throw err;
        c.set("authError", err);
      }
    }
    await next();
  };
}
