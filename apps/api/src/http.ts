import type { Context, MiddlewareHandler } from "hono";
import { type Auth, unauthenticated } from "./auth";
import {
  allowedRoles,
  allowedScopes,
  checkResponse,
  isPublicOperation,
  validateBody,
  validateParameters,
} from "./contract";
import { ApiError, errorBody } from "./errors";

export type Env = {
  Variables: { operationId?: string; auth?: Auth; authError?: ApiError };
};

const forbidden = (roles: string[]) =>
  new ApiError(
    403,
    "FORBIDDEN",
    `Action réservée au rôle : ${roles.join(", ")}.`,
  );

const outOfScope = (scopes: string[]) =>
  new ApiError(
    403,
    "FORBIDDEN",
    scopes.length > 0
      ? `Action réservée aux jetons de portée : ${scopes.join(", ")}.`
      : "Ce jeton a une portée limitée qui ne couvre pas cette action.",
  );

/**
 * Règle des portées (D38), dans les deux sens, pour les opérations PRIVÉES (les
 * publiques ne lisent aucun jeton) : une opération qui déclare `x-scopes` exige
 * un jeton qui porte l'une d'elles ; un jeton qui porte une portée n'atteint QUE
 * les opérations privées qui la déclarent. Un jeton de compte n'a pas de portée :
 * il passe partout où son rôle passe, sauf sur une opération réservée à une portée.
 */
export function scopeAllows(scopes: string[], tokenScope?: string): boolean {
  if (scopes.length === 0 && tokenScope === undefined) return true;
  return tokenScope !== undefined && scopes.includes(tokenScope);
}

function readParams(c: Context<Env>, operationId: string) {
  c.set("operationId", operationId);
  return validateParameters(operationId, {
    path: c.req.param(),
    query: c.req.query(),
    header: (name) => c.req.header(name),
  });
}

/**
 * Lie un handler à une opération PRIVÉE du contrat (operationId). Privé par
 * défaut : sans jeton valide, 401 avant toute validation et toute lecture en base.
 * Le handler reçoit les paramètres validés et l'appelant (`auth`, jeton vérifié).
 */
export function operation<P = Record<string, unknown>>(
  operationId: string,
  handler: (c: Context<Env>, params: P, auth: Auth) => Promise<Response>,
) {
  // Vérifié au démarrage : une route que le contrat dit publique doit le déclarer
  // avec publicOperation(), sinon l'API refuse de démarrer.
  if (isPublicOperation(operationId)) {
    throw new Error(
      `${operationId} est publique dans le contrat : utilisez publicOperation().`,
    );
  }
  // Refus par défaut (D25) : une route privée sans `x-roles` dans le contrat
  // n'est ouverte à personne, donc l'API refuse de démarrer plutôt que de deviner.
  const roles = allowedRoles(operationId);
  if (roles.length === 0) {
    throw new Error(
      `${operationId} ne déclare aucun rôle (x-roles) dans le contrat.`,
    );
  }
  const scopes = allowedScopes(operationId);
  return async (c: Context<Env>) => {
    c.set("operationId", operationId);
    const auth = c.get("auth");
    if (!auth) throw c.get("authError") ?? unauthenticated();
    // Contrôle du rôle ICI, pour toutes les routes : impossible de l'oublier
    // dans un handler, puisque le handler ne s'exécute pas sans lui.
    if (!roles.includes(auth.role)) throw forbidden(roles);
    // Puis la portée, au même endroit et pour la même raison (D38). Seconde
    // barrière : un jeton partenaire est déjà refusé par `x-roles` partout
    // ailleurs, mais une route qui ajouterait `partner` à ses rôles sans déclarer
    // sa portée resterait fermée au jeton limité.
    if (!scopeAllows(scopes, auth.scope)) throw outOfScope(scopes);
    return handler(c, readParams(c, operationId) as P, auth);
  };
}

/**
 * Déclaration INTENTIONNELLE d'une route publique (aucun jeton exigé). Le contrat
 * doit aussi la déclarer publique (`security: []`), sinon l'API refuse de démarrer :
 * une route ne devient jamais publique par oubli, ni d'un seul côté.
 */
export function publicOperation<P = Record<string, unknown>>(
  operationId: string,
  handler: (c: Context<Env>, params: P) => Promise<Response>,
) {
  if (!isPublicOperation(operationId)) {
    throw new Error(
      `${operationId} est privée dans le contrat : publicOperation() refusée.`,
    );
  }
  return async (c: Context<Env>) => handler(c, readParams(c, operationId) as P);
}

/**
 * Filet du « privé par défaut » : une route écrite sans operation() ni
 * publicOperation() n'a rien déclaré. Elle ne renvoie jamais de succès.
 */
export const undeclaredRouteGuard: MiddlewareHandler<Env> = async (c, next) => {
  await next();
  if (c.res.status < 400 && !c.get("operationId")) {
    console.error(
      `Route sans déclaration d'accès : ${c.req.method} ${c.req.path}`,
    );
    c.res = new Response(
      JSON.stringify(
        errorBody("INTERNAL_ERROR", "Erreur interne. Réessayez plus tard."),
      ),
      { status: 500, headers: { "content-type": "application/json" } },
    );
  }
};

/** Lit le corps JSON (400 si illisible) puis le valide contre le contrat (422). */
export async function readBody<T>(
  c: Context<Env>,
  operationId: string,
): Promise<T> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new ApiError(
      400,
      "INVALID_JSON",
      "Le corps de la requête n'est pas un JSON lisible.",
    );
  }
  validateBody(operationId, raw);
  return raw as T;
}

/**
 * Garde-fou de développement et de test (VALIDATE_RESPONSES=true) :
 * toute réponse qui s'écarte du contrat devient une 500 explicite.
 */
export const contractGuard: MiddlewareHandler<Env> = async (c, next) => {
  await next();
  const operationId = c.get("operationId");
  if (!operationId) return;
  if (!c.res.headers.get("content-type")?.includes("json")) return;
  const body = await c.res.clone().json();
  const problems = checkResponse(operationId, c.res.status, body);
  if (problems) {
    c.res = new Response(
      JSON.stringify(
        errorBody(
          "CONTRACT_VIOLATION",
          `La réponse de ${operationId} ne respecte pas le contrat.`,
          problems,
        ),
      ),
      { status: 500, headers: { "content-type": "application/json" } },
    );
  }
};
