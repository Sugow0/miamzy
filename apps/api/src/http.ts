import type { Context, MiddlewareHandler } from "hono";
import { type Auth, unauthenticated } from "./auth";
import {
  allowedRoles,
  allowedScopes,
  checkResponse,
  checkResponseMediaType,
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

const invalidForm = (message: string) =>
  new ApiError(400, "INVALID_FORM", message);

/**
 * Lit un formulaire `application/x-www-form-urlencoded` (2.6.0 : page
 * d'autorisation, échange de code OAuth) puis le valide contre le contrat (422),
 * comme readBody() pour un JSON. 400 si ce n'est pas un formulaire, ou si un champ
 * est répété : la RFC 6749 l'interdit, et on ne choisit pas en silence lequel garder.
 */
export async function readForm<T>(
  c: Context<Env>,
  operationId: string,
): Promise<T> {
  const type = c.req.header("content-type") ?? "";
  if (!/^application\/x-www-form-urlencoded\s*(;|$)/i.test(type)) {
    throw invalidForm(
      "Le corps doit être un formulaire (application/x-www-form-urlencoded).",
    );
  }
  // Une Map, puis Object.fromEntries : un champ nommé `__proto__` reste un champ
  // ordinaire (refusé ensuite par le contrat), il ne touche pas au prototype.
  const fields = new Map<string, string>();
  for (const [name, value] of new URLSearchParams(await c.req.text())) {
    if (fields.has(name)) {
      throw invalidForm(`Le champ ${name} est envoyé plusieurs fois.`);
    }
    fields.set(name, value);
  }
  const form = Object.fromEntries(fields);
  validateBody(operationId, form);
  return form as T;
}

/** Type de média d'une réponse (`text/html`), sans ses paramètres (`; charset=…`). */
function mediaTypeOf(res: Response): string | null {
  const type = res.headers.get("content-type");
  return type ? (type.split(";")[0] ?? "").trim().toLowerCase() : null;
}

/**
 * Garde-fou de développement et de test (VALIDATE_RESPONSES=true) :
 * toute réponse qui s'écarte du contrat devient une 500 explicite. Le statut et
 * le type de média sont contrôlés pour toute réponse (une page HTML comprise,
 * 2.6.0) ; le corps, pour une réponse JSON.
 */
export const contractGuard: MiddlewareHandler<Env> = async (c, next) => {
  await next();
  const operationId = c.get("operationId");
  if (!operationId) return;
  const mediaType = mediaTypeOf(c.res);
  const problems =
    checkResponseMediaType(operationId, c.res.status, mediaType) ??
    (mediaType === "application/json"
      ? checkResponse(operationId, c.res.status, await c.res.clone().json())
      : null);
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
