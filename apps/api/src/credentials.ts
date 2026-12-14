// Vérification d'un e-mail et d'un mot de passe, partagée par la connexion
// (`POST /v1/tokens`, bloc 2, étapes 2 et 6) et par la page d'autorisation
// (`POST /v1/oauth/authorize`, étape 12, D41) : mêmes compteurs anti force brute,
// même hash leurre, même journal. Deux portes vers le même mot de passe, un seul
// gardien : sinon un attaquant bloqué sur l'une essaierait sur l'autre.

import type { SQL } from "bun";
import type { Role } from "./auth";
import type { LoginGuard } from "./login-guard";
import { hashPassword, verifyPassword } from "./passwords";
import { truncateIp } from "./rate-limit";

// Hash d'un mot de passe que personne ne connaît. Quand l'e-mail est inconnu, on
// vérifie quand même contre lui : la réponse prend le même temps (environ 12 ms
// d'Argon2id) que le compte existe ou non. Sans cela, un attaquant distinguerait
// les deux cas au chronomètre, même avec un message identique.
export const DECOY_HASH = hashPassword(crypto.randomUUID());

/** Un hash illisible (comptes du seed sans mot de passe) vaut un échec, pas une 500. */
export async function passwordMatches(password: string, hash: string) {
  try {
    return await verifyPassword(password, hash);
  } catch {
    return false;
  }
}

/**
 * Le compte si l'e-mail et le mot de passe sont bons, `null` sinon (compte
 * inconnu et mauvais mot de passe : même résultat, même temps). Lève 429
 * `LOGIN_LOCKED` si le compte ou l'adresse IP est bloqué (D27, D28).
 */
export async function checkCredentials(
  sql: SQL,
  guard: LoginGuard,
  credentials: { email: string; password: string; ip: string },
): Promise<{ id: string; role: Role } | null> {
  // Clé du compte : l'e-mail tapé, qu'il existe ou non. Compter aussi les
  // e-mails inconnus évite qu'un blocage révèle qu'un compte existe.
  const account = credentials.email.toLowerCase();
  // Clé de l'IP : arrête celui qui essaie un mot de passe courant sur
  // beaucoup de comptes différents, 4 essais chacun (D28).
  const ip = credentials.ip;
  // Avant toute vérification ET toute attente : pendant un blocage, même le
  // bon mot de passe est refusé (sinon l'attaquant saurait qu'il a trouvé),
  // et l'essai est compté avant le premier await (requêtes parallèles).
  const attempt = guard.attempt(account, ip);

  const [user]: { id: string; role: Role; password_hash: string }[] = await sql`
    SELECT id, role, password_hash FROM users
    WHERE email = ${account}`;

  const ok = await passwordMatches(
    credentials.password,
    user ? user.password_hash : await DECOY_HASH,
  );
  if (!user || !ok) {
    // Journal de sécurité : ni le mot de passe tenté, ni l'e-mail tapé (un
    // utilisateur tape parfois son mot de passe dans le champ e-mail), ni
    // l'IP complète (donnée personnelle). L'id du compte suffit pour
    // enquêter ; « inconnu » sinon.
    console.warn(
      `[connexion] échec compte=${user ? user.id : "inconnu"} réseau=${truncateIp(ip)} échecs compte=${attempt.account.failures}/${attempt.maxAccount}${attempt.account.locked ? " -> compte bloqué" : ""}, échecs ip=${attempt.ip.failures}/${attempt.maxIp}${attempt.ip.locked ? " -> ip bloquée" : ""}`,
    );
    return null;
  }
  guard.success(account, ip, attempt);
  return { id: user.id, role: user.role };
}
