// Jetons d'accès (bloc 2, étape 2, voir DECISIONS.md D17 à D19).
// JWT signé en HS256 avec hono/jwt : aucune dépendance à ajouter.

import type { MiddlewareHandler } from "hono";
import { sign, verify } from "hono/jwt";
import { JwtTokenExpired } from "hono/utils/jwt/types";
import { ApiError } from "./errors";

// `partner` (bloc 2, étape 10, D37) et `delegate` (bloc 2, étape 12, D41) ne sont
// PAS des rôles de compte : ils n'existent que dans les jetons limités (partenaire,
// application autorisée par un client), jamais dans la colonne `users.role`.
export const ROLES = [
  "client",
  "courier",
  "admin",
  "partner",
  "delegate",
] as const;
export type Role = (typeof ROLES)[number];

/** Portées qu'un jeton limité peut porter (`x-scopes` du contrat, D38). */
export const SCOPES = ["orders:read"] as const;
export type Scope = (typeof SCOPES)[number];

/**
 * Qui fait la requête, tel que le jeton VÉRIFIÉ le dit. `userId` est le `sub` du
 * jeton : l'id d'un compte, celui d'une ligne `partners` pour un partenaire, ou
 * celui d'une ligne `oauth_grants` (l'accord) pour un jeton délégué.
 * `scope` n'existe que pour un jeton limité ; `restaurantId` que pour un
 * partenaire ; `ownerId` (le client dont l'application lit les commandes) que
 * pour un jeton délégué.
 */
export type Auth = {
  userId: string;
  role: Role;
  scope?: Scope;
  restaurantId?: string;
  ownerId?: string;
};

export type AuthConfig = { secret: string; ttlSeconds: number };

/** Durée de vie maximale d'un jeton d'accès : 15 minutes (énoncé, D19). */
export const MAX_TTL_SECONDS = 900;

/**
 * Durée de vie d'un jeton partenaire : 30 jours (D37). Acceptable parce que le
 * retrait ne dépend pas de l'expiration : chaque requête relit la ligne
 * `partners` (D39). Distincte de JWT_TTL_SECONDS, qui reste plafonné à 900.
 */
export const PARTNER_TTL_SECONDS = 30 * 24 * 60 * 60;

/**
 * Durée de vie d'un jeton délégué : 1 heure (D41). Le retrait par le client est
 * immédiat (relecture de `oauth_grants`, D42) ; la durée borne seulement un jeton
 * oublié. Sans jeton de rafraîchissement, l'application redemande l'accord ensuite.
 */
export const DELEGATE_TTL_SECONDS = 60 * 60;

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

/**
 * Partenaire dont l'accès a été retiré (ou dont la ligne n'existe plus), D39.
 * Comme TOKEN_EXPIRED, on le dit : la réponse dit au partenaire quoi faire et
 * n'aide pas à fabriquer un jeton (il faut déjà un jeton bien signé pour la voir).
 */
export const tokenRevoked = () =>
  new ApiError(
    401,
    "TOKEN_REVOKED",
    "L'accès de ce partenaire a été retiré : ce jeton n'est plus valable.",
  );

/** Jeton délégué dont le client a retiré l'accord (ou accord inconnu), D42. */
export const grantRevoked = () =>
  new ApiError(
    401,
    "TOKEN_REVOKED",
    "Le client a retiré son accord à cette application : ce jeton n'est plus valable.",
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
 * Jeton partenaire (D37) : même clé et même algorithme que les jetons de compte.
 * Il dit ce qu'il autorise (`scope`) et sur quoi (`restaurantId`), et qui le porte
 * (`sub`, l'id du partenaire). Aucun nom ni donnée personnelle : lisible sans la clé.
 */
export function signPartnerToken(
  partner: { partnerId: string; restaurantId: string },
  secret: string,
  now = Math.floor(Date.now() / 1000),
): Promise<string> {
  return sign(
    {
      sub: partner.partnerId,
      role: "partner",
      scope: "orders:read",
      restaurantId: partner.restaurantId,
      iat: now,
      exp: now + PARTNER_TTL_SECONDS,
    },
    secret,
    ALG,
  );
}

/**
 * Jeton délégué (D41) : même clé et même algorithme. `sub` est l'id de l'ACCORD
 * (ce qu'on retire), `userId` le client dont il lit les commandes. Aucun nom ni
 * donnée personnelle : lisible sans la clé (D18).
 */
export function signDelegateToken(
  grant: { grantId: string; userId: string },
  secret: string,
  now = Math.floor(Date.now() / 1000),
): Promise<string> {
  return sign(
    {
      sub: grant.grantId,
      role: "delegate",
      scope: "orders:read",
      userId: grant.userId,
      iat: now,
      exp: now + DELEGATE_TTL_SECONDS,
    },
    secret,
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
  const { sub, role, exp, scope, restaurantId, userId } = payload;
  if (
    // hono ne contrôle `exp` que s'il est présent : sans lui, un jeton
    // correctement signé serait valable pour toujours (D19).
    typeof exp !== "number" ||
    typeof sub !== "string" ||
    !UUID.test(sub) ||
    !ROLES.includes(role as Role) ||
    // Une portée inconnue n'est pas « aucune portée » : le jeton est mal formé.
    (scope !== undefined && !SCOPES.includes(scope as Scope)) ||
    // Le restaurant n'a de sens que pour un partenaire, et il lui est obligatoire.
    (role === "partner"
      ? typeof restaurantId !== "string" || !UUID.test(restaurantId)
      : restaurantId !== undefined) ||
    // Le client n'a de sens que pour un jeton délégué, qui l'exige, avec sa portée.
    (role === "delegate"
      ? typeof userId !== "string" || !UUID.test(userId) || scope === undefined
      : userId !== undefined)
  ) {
    throw unauthenticated();
  }
  return {
    userId: sub,
    role: role as Role,
    ...(scope !== undefined && { scope: scope as Scope }),
    ...(role === "partner" && { restaurantId: restaurantId as string }),
    ...(role === "delegate" && { ownerId: (userId as string).toLowerCase() }),
  };
}

/**
 * Ce qui dit si un jeton limité vaut encore, relu à CHAQUE requête : la ligne
 * d'un partenaire (D39), l'accord d'un client à une application (D42).
 */
export type RevocationChecks = {
  partnerIsActive: (partnerId: string) => Promise<boolean>;
  grantIsActive: (grantId: string, userId: string) => Promise<boolean>;
};

/**
 * Lit le jeton s'il y en a un, sans rien refuser : c'est `operation()` qui
 * exige un jeton (privé par défaut) et `publicOperation()` qui s'en passe.
 */
export function authenticate(
  config: AuthConfig,
  checks: RevocationChecks,
): MiddlewareHandler<{
  Variables: { auth?: Auth; authError?: ApiError };
}> {
  return async (c, next) => {
    const header = c.req.header("authorization");
    if (header) {
      // « Bearer », un ou plusieurs espaces, le jeton, rien après (RFC 7235).
      const token = /^Bearer +(\S+)$/i.exec(header)?.[1];
      try {
        if (!token) throw unauthenticated();
        const auth = await verifyAccessToken(token, config);
        // La signature dit qui appelle et ce qu'il peut faire ; la ligne
        // `partners` dit si c'est encore permis. Retrait immédiat, sans changer
        // la clé ni toucher aux autres jetons. Un compte ne paie pas cette lecture.
        if (
          auth.role === "partner" &&
          !(await checks.partnerIsActive(auth.userId))
        ) {
          throw tokenRevoked();
        }
        // De même, l'accord du client dit si l'application peut encore lire :
        // retiré, il coupe ses jetons à la requête suivante (D42).
        if (
          auth.role === "delegate" &&
          !(await checks.grantIsActive(auth.userId, auth.ownerId ?? ""))
        ) {
          throw grantRevoked();
        }
        c.set("auth", auth);
      } catch (err) {
        if (!(err instanceof ApiError)) throw err;
        c.set("authError", err);
      }
    }
    await next();
  };
}
