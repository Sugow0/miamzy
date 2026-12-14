import type { SQL } from "bun";
import { type Context, Hono } from "hono";
import type { components, operations } from "../api";
import {
  type AuthConfig,
  DELEGATE_TTL_SECONDS,
  signDelegateToken,
} from "../auth";
import {
  type ConsentRequest,
  consentPage,
  invalidRequestPage,
  setPageHeaders,
} from "../consent-page";
import { checkCredentials } from "../credentials";
import { ApiError } from "../errors";
import { type Env, publicOperation, readForm } from "../http";
import type { LoginGuard } from "../login-guard";
import {
  authenticateClient,
  findClient,
  grantWithCode,
  OAUTH_SCOPE,
  parseBasicAuth,
  redeemCode,
} from "../oauth";
import { clientKey } from "../rate-limit";

type ConsentQuery = operations["showConsentPage"]["parameters"]["query"];
type ConsentForm = components["schemas"]["ConsentForm"];
type OAuthTokenRequest = components["schemas"]["OAuthTokenRequest"];
type OAuthToken = components["schemas"]["OAuthToken"];

const invalidGrant = () =>
  new ApiError(
    400,
    "INVALID_GRANT",
    "Ce code d'autorisation n'est pas valable : inconnu, expiré, déjà utilisé ou émis pour une autre demande.",
  );

const invalidClient = (message: string) =>
  new ApiError(400, "INVALID_CLIENT", message);

/**
 * Qui dit être l'application (RFC 6749, section 2.3.1) : l'en-tête
 * `Authorization` OU les deux champs du formulaire, jamais les deux, pour qu'il
 * n'y ait pas à choisir lequel croire. Tout en-tête `Authorization` compte comme
 * une tentative Basic : un autre schéma est illisible ici.
 */
function clientCredentials(
  header: string | undefined,
  form: OAuthTokenRequest,
): { clientId: string; clientSecret: string } {
  const inForm =
    form.client_id !== undefined || form.client_secret !== undefined;
  if (header !== undefined && inForm) {
    throw invalidClient(
      "Authentifiez l'application d'une seule façon : en-tête Authorization Basic ou champs client_id et client_secret, pas les deux.",
    );
  }
  if (header !== undefined) {
    const basic = parseBasicAuth(header);
    if (!basic) {
      throw invalidClient(
        "En-tête Authorization illisible : attendu Basic base64(client_id:client_secret), valeurs encodées pour une URL.",
      );
    }
    return basic;
  }
  if (form.client_id === undefined || form.client_secret === undefined) {
    throw invalidClient(
      "Authentification de l'application absente : en-tête Authorization Basic, ou champs client_id et client_secret ensemble.",
    );
  }
  return { clientId: form.client_id, clientSecret: form.client_secret };
}

/** Retour vers l'application : son adresse enregistrée, complétée de `params`. */
function redirectBack(
  c: Context<Env>,
  redirectUri: string,
  params: Record<string, string>,
) {
  const url = new URL(redirectUri);
  for (const [name, value] of Object.entries(params)) {
    url.searchParams.set(name, value);
  }
  return c.redirect(url.toString(), 302);
}

/**
 * Écran d'autorisation et échange du code (bloc 2, étape 12, D41). Trois
 * opérations PUBLIQUES : le client n'a pas encore de jeton quand il arrive sur la
 * page, et l'application s'authentifie avec son secret, pas avec un jeton.
 */
export function oauthRoutes(
  sql: SQL,
  auth: AuthConfig,
  guard: LoginGuard,
  trustProxy: boolean,
) {
  const app = new Hono<Env>();

  /**
   * L'application, si l'adresse de retour est EXACTEMENT celle qu'elle a
   * enregistrée (ni préfixe, ni sous-domaine, ni paramètre ajouté), sinon null.
   * Sans cette égalité, n'importe qui fabriquerait un lien Miamzy qui renvoie le
   * client, et son code, vers un site piégé (redirection ouverte).
   */
  async function registered(clientId: string, redirectUri: string) {
    const client = await findClient(sql, clientId);
    return client && client.redirectUri === redirectUri ? client : null;
  }

  /** Page d'erreur 400, sans redirection ni lien : l'adresse reçue n'est pas sûre. */
  function invalidRequest(c: Context<Env>) {
    setPageHeaders(c);
    return c.html(invalidRequestPage(), 400);
  }

  app.get(
    "/authorize",
    publicOperation<ConsentQuery>("showConsentPage", async (c, query) => {
      const client = await registered(query.client_id, query.redirect_uri);
      if (!client) return invalidRequest(c);
      setPageHeaders(c, new URL(client.redirectUri).origin);
      return c.html(
        consentPage({
          clientId: client.id,
          appName: client.name,
          redirectUri: client.redirectUri,
          state: query.state,
          scope: query.scope,
        }),
        200,
      );
    }),
  );

  app.post(
    "/authorize",
    publicOperation("submitConsent", async (c) => {
      const form = await readForm<ConsentForm>(c, "submitConsent");
      // Les champs cachés viennent du navigateur : on revérifie tout, comme si
      // la page n'avait jamais existé.
      const client = await registered(form.client_id, form.redirect_uri);
      if (!client) return invalidRequest(c);
      setPageHeaders(c, new URL(client.redirectUri).origin);

      if (form.decision === "deny") {
        return redirectBack(c, client.redirectUri, {
          error: "access_denied",
          state: form.state,
        });
      }

      const request: ConsentRequest = {
        clientId: client.id,
        appName: client.name,
        redirectUri: client.redirectUri,
        state: form.state,
        scope: form.scope,
      };
      const email = form.email ?? "";
      let user: Awaited<ReturnType<typeof checkCredentials>>;
      try {
        // Le même garde que POST /v1/tokens (D27, D28) : les échecs ici et là
        // s'additionnent sur le même compte et la même adresse IP.
        user = await checkCredentials(sql, guard, {
          email,
          password: form.password ?? "",
          ip: clientKey(c, trustProxy),
        });
      } catch (err) {
        // Blocage : la page le dit, avec le même Retry-After que la connexion.
        if (!(err instanceof ApiError) || err.status !== 429) throw err;
        for (const [name, value] of Object.entries(err.headers)) {
          c.header(name, value);
        }
        return c.html(
          consentPage(request, { message: err.message, email }),
          429,
        );
      }
      // Message générique, page réaffichée, aucune redirection : l'application
      // n'apprend même pas qu'un essai a échoué.
      if (!user) {
        return c.html(
          consentPage(request, {
            message: "E-mail ou mot de passe incorrect.",
            email,
          }),
          401,
        );
      }
      // Un livreur ou un admin n'a pas de commandes de client à partager.
      if (user.role !== "client") {
        return c.html(
          consentPage(request, {
            message:
              "Seul un compte client peut autoriser une application à lire ses commandes. Aucun accès n'a été donné.",
            email,
          }),
          403,
        );
      }

      const { code } = await grantWithCode(sql, user.id, client.id);
      return redirectBack(c, client.redirectUri, { code, state: form.state });
    }),
  );

  app.post(
    "/token",
    publicOperation("exchangeAuthorizationCode", async (c) => {
      const form = await readForm<OAuthTokenRequest>(
        c,
        "exchangeAuthorizationCode",
      );
      // L'application d'abord : sans son secret, le code n'est même pas regardé
      // (ni consommé : celui qui l'a volé sans le secret ne peut pas le « brûler »).
      const { clientId, clientSecret } = clientCredentials(
        c.req.header("authorization"),
        form,
      );
      const client = await authenticateClient(sql, clientId, clientSecret);
      if (!client) {
        throw invalidClient("Application inconnue ou secret incorrect.");
      }
      // La même adresse de retour que dans la demande (RFC 6749, 4.1.3) : la
      // seule enregistrée.
      if (form.redirect_uri !== client.redirectUri) throw invalidGrant();
      const grant = await redeemCode(sql, form.code, client.id);
      if (!grant) throw invalidGrant();

      const token: OAuthToken = {
        access_token: await signDelegateToken(grant, auth.secret),
        token_type: "Bearer",
        expires_in: DELEGATE_TTL_SECONDS,
        scope: OAUTH_SCOPE,
        user_id: grant.userId,
      };
      // RFC 6749, 5.1 : un jeton ne reste dans aucun cache.
      c.header("Cache-Control", "no-store");
      c.header("Pragma", "no-cache");
      return c.json(token, 200);
    }),
  );

  return app;
}
