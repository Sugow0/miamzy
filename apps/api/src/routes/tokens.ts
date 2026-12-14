import type { SQL } from "bun";
import { Hono } from "hono";
import type { components } from "../api";
import { type AuthConfig, type Role, signAccessToken } from "../auth";
import { ApiError } from "../errors";
import { type Env, publicOperation, readBody } from "../http";
import type { LoginGuard } from "../login-guard";
import { hashPassword, verifyPassword } from "../passwords";
import { clientKey, truncateIp } from "../rate-limit";

type Token = components["schemas"]["Token"];
type CreateTokenRequest = components["schemas"]["CreateTokenRequest"];

// Hash d'un mot de passe que personne ne connaît. Quand l'e-mail est inconnu, on
// vérifie quand même contre lui : la réponse prend le même temps (environ 12 ms
// d'Argon2id) que le compte existe ou non. Sans cela, un attaquant distinguerait
// les deux cas au chronomètre, même avec un message identique.
const DECOY_HASH = hashPassword(crypto.randomUUID());

const invalidCredentials = () =>
  new ApiError(401, "INVALID_CREDENTIALS", "E-mail ou mot de passe incorrect.");

/** Un hash illisible (comptes du seed sans mot de passe) vaut un échec, pas une 500. */
async function passwordMatches(password: string, hash: string) {
  try {
    return await verifyPassword(password, hash);
  } catch {
    return false;
  }
}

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
      // Clé du compte : l'e-mail tapé, qu'il existe ou non. Compter aussi les
      // e-mails inconnus évite qu'un blocage révèle qu'un compte existe.
      const account = body.email.toLowerCase();
      // Clé de l'IP : arrête celui qui essaie un mot de passe courant sur
      // beaucoup de comptes différents, 4 essais chacun (D28).
      const ip = clientKey(c, trustProxy);
      // Avant toute vérification ET toute attente : pendant un blocage, même le
      // bon mot de passe est refusé (sinon l'attaquant saurait qu'il a trouvé),
      // et l'essai est compté avant le premier await (requêtes parallèles).
      const attempt = guard.attempt(account, ip);

      const [user]: { id: string; role: Role; password_hash: string }[] =
        await sql`
          SELECT id, role, password_hash FROM users
          WHERE email = ${account}`;

      const ok = await passwordMatches(
        body.password,
        user ? user.password_hash : await DECOY_HASH,
      );
      // Même erreur, même corps, compte inconnu ou mauvais mot de passe.
      if (!user || !ok) {
        // Journal de sécurité : ni le mot de passe tenté, ni l'e-mail tapé (un
        // utilisateur tape parfois son mot de passe dans le champ e-mail), ni
        // l'IP complète (donnée personnelle). L'id du compte suffit pour
        // enquêter ; « inconnu » sinon.
        console.warn(
          `[connexion] échec compte=${user ? user.id : "inconnu"} réseau=${truncateIp(ip)} échecs compte=${attempt.account.failures}/${attempt.maxAccount}${attempt.account.locked ? " -> compte bloqué" : ""}, échecs ip=${attempt.ip.failures}/${attempt.maxIp}${attempt.ip.locked ? " -> ip bloquée" : ""}`,
        );
        throw invalidCredentials();
      }
      guard.success(account, ip, attempt);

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
