// Écran d'autorisation (bloc 2, étape 12, D41 et D42) : applications tierces
// enregistrées, accords donnés par les clients, codes d'autorisation à usage
// unique. Utilisé par les routes `/v1/oauth/*`, par le script `oauth:register` et
// par les tests.

import { createHash, randomBytes } from "node:crypto";
import type { SQL } from "bun";
import { DECOY_HASH, passwordMatches } from "./credentials";
import { hashPassword } from "./passwords";

/** Seule portée qu'une application peut demander aujourd'hui. */
export const OAUTH_SCOPE = "orders:read";

/** Durée de validité d'un code d'autorisation (D41) : le temps d'une redirection. */
export const CODE_TTL_SECONDS = 60;

/** 32 octets aléatoires en base64url : un code ou un secret impossible à deviner. */
export const randomToken = () => randomBytes(32).toString("base64url");

/**
 * Empreinte d'un code : le code lui-même n'est jamais écrit en base. SHA-256 et
 * non Argon2 : on retrouve le code PAR son empreinte (il faut un calcul sans
 * sel), et 32 octets aléatoires ne se devinent pas, même avec un calcul rapide.
 */
export const codeHash = (code: string) =>
  createHash("sha256").update(code).digest("hex");

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Contrôle l'adresse de retour d'une application qu'on enregistre. Renvoie la
 * raison du refus, ou null si elle est acceptable. Elle est gardée TELLE QUELLE :
 * la comparaison avec celle d'une demande se fait au caractère près.
 */
export function redirectUriProblem(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "ce n'est pas une adresse web absolue";
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return "seuls http et https sont acceptés";
  }
  // En clair, le code d'autorisation passerait sur le réseau : https, sauf sur
  // la machine elle-même (développement, preuve).
  if (url.protocol === "http:" && !LOOPBACK.has(url.hostname)) {
    return "https obligatoire, sauf pour localhost";
  }
  // RFC 6749, 3.1.2 : pas de fragment. Pas d'identifiants dans l'adresse non plus.
  if (value.includes("#")) return "pas de fragment (#)";
  if (url.username || url.password) return "pas d'identifiants dans l'adresse";
  // Code 0 à 32 (contrôles et espace) ou 127 : rien de tout cela dans une adresse.
  const invisible = [...value].some((ch) => {
    const code = ch.charCodeAt(0);
    return code <= 32 || code === 127;
  });
  if (value.length > 2048 || invisible) {
    return "2048 caractères au plus, sans espace ni caractère de contrôle";
  }
  return null;
}

/**
 * Enregistre une application. Le secret est renvoyé UNE fois et n'est gardé que
 * haché (Argon2id, comme un mot de passe : D15) ; perdu, on enregistre à nouveau.
 */
export async function registerClient(
  sql: SQL,
  name: string,
  redirectUri: string,
): Promise<{ clientId: string; clientSecret: string }> {
  const clientSecret = randomToken();
  const [row] = await sql`
    INSERT INTO oauth_clients (name, redirect_uri, secret_hash)
    VALUES (${name}, ${redirectUri}, ${await hashPassword(clientSecret)})
    RETURNING id`;
  return { clientId: row.id, clientSecret };
}

export type OauthClient = { id: string; name: string; redirectUri: string };

/** L'application telle qu'enregistrée, ou null si l'id est inconnu. */
export async function findClient(
  sql: SQL,
  clientId: string,
): Promise<OauthClient | null> {
  // Une application désactivée (`oauth:revoke`) n'existe plus pour la page.
  const [row] = await sql`
    SELECT id, name, redirect_uri FROM oauth_clients
    WHERE id = ${clientId} AND revoked_at IS NULL`;
  return row
    ? { id: row.id, name: row.name, redirectUri: row.redirect_uri }
    : null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Même plafond que `client_secret` dans le formulaire (contrat). */
const SECRET_MAX_LENGTH = 128;

/** Décode une valeur encodée pour un formulaire : `+` vaut une espace. */
function formDecode(value: string): string | null {
  try {
    return decodeURIComponent(value.replaceAll("+", " "));
  } catch {
    return null; // un `%` qui n'annonce pas deux chiffres hexadécimaux
  }
}

/**
 * Lit `Authorization: Basic base64(client_id:client_secret)` (RFC 6749,
 * section 2.3.1) : chaque valeur est encodée pour une URL AVANT le base64, ce qui
 * permet un `:` dans le secret. null si l'en-tête est illisible : base64 faux,
 * pas de `:`, encodage faux, identifiant qui n'est pas un UUID, secret vide ou
 * trop long. Tout cela donne la même réponse qu'un mauvais secret.
 */
export function parseBasicAuth(
  header: string,
): { clientId: string; clientSecret: string } | null {
  // « Basic », un ou plusieurs espaces, du base64 strict, rien après.
  const encoded = /^Basic +([A-Za-z0-9+/]+={0,2})$/i.exec(header)?.[1];
  if (!encoded) return null;
  let decoded: string;
  try {
    const bytes = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
    decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  const colon = decoded.indexOf(":");
  if (colon < 0) return null;
  const clientId = formDecode(decoded.slice(0, colon));
  const clientSecret = formDecode(decoded.slice(colon + 1));
  if (clientId === null || clientSecret === null) return null;
  if (!UUID.test(clientId)) return null;
  if (clientSecret.length < 1 || clientSecret.length > SECRET_MAX_LENGTH) {
    return null;
  }
  return { clientId, clientSecret };
}

/**
 * L'application si son secret est le bon, null sinon. Application inconnue :
 * le secret est quand même vérifié contre un hash leurre, même temps de réponse
 * (même raison que pour la connexion, D18).
 */
export async function authenticateClient(
  sql: SQL,
  clientId: string,
  secret: string,
): Promise<OauthClient | null> {
  const [row] = await sql`
    SELECT id, name, redirect_uri, secret_hash FROM oauth_clients
    WHERE id = ${clientId} AND revoked_at IS NULL`;
  const ok = await passwordMatches(
    secret,
    row ? row.secret_hash : await DECOY_HASH,
  );
  return row && ok
    ? { id: row.id, name: row.name, redirectUri: row.redirect_uri }
    : null;
}

/**
 * Le client a dit oui : un code à usage unique de 60 secondes, sur l'accord ACTIF
 * qu'il a déjà donné à cette application s'il existe (revue de la PR #27, D42),
 * sinon sur un accord neuf. Une ligne par application dans la liste du client, et
 * un seul retrait coupe tous les jetons de l'application. Tout ou rien.
 */
export async function grantWithCode(
  sql: SQL,
  userId: string,
  clientId: string,
): Promise<{ grantId: string; code: string }> {
  const code = randomToken();
  const grantId = await sql.begin(async (tx) => {
    // Verrou sur la ligne du compte : deux « Autoriser » simultanés du même client
    // passent l'un après l'autre, et le second trouve l'accord créé par le premier.
    // (Un index unique partiel serait plus sûr, mais Prisma ne le modélise pas
    // sans fonction en préversion : `db:drift` le signalerait.)
    await tx`SELECT 1 FROM users WHERE id = ${userId} FOR UPDATE`;
    const [active] = await tx`
      SELECT id FROM oauth_grants
      WHERE user_id = ${userId} AND client_id = ${clientId}
        AND scope = ${OAUTH_SCOPE} AND revoked_at IS NULL
      ORDER BY id LIMIT 1`;
    const [grant] = active
      ? [active]
      : await tx`
          INSERT INTO oauth_grants (user_id, client_id, scope)
          VALUES (${userId}, ${clientId}, ${OAUTH_SCOPE})
          RETURNING id`;
    await tx`
      INSERT INTO oauth_codes (code_hash, grant_id, expires_at)
      VALUES (${codeHash(code)}, ${grant.id}, now() + make_interval(secs => ${CODE_TTL_SECONDS}))`;
    return grant.id as string;
  });
  return { grantId, code };
}

/**
 * Échange un code contre l'accord qu'il désigne, une seule fois (D41). null si
 * le code est inconnu, émis pour une autre application, expiré, déjà utilisé, ou
 * si l'accord a été retiré entre-temps.
 *
 * Un code présenté une SECONDE fois a peut-être été volé (journal, historique du
 * navigateur) : l'accord est retiré, donc le jeton déjà émis avec ce code est
 * refusé lui aussi (RFC 6749, 4.1.2). La transaction se termine normalement (on
 * renvoie null au lieu de lever) pour que ce retrait soit bien écrit.
 */
export async function redeemCode(
  sql: SQL,
  code: string,
  clientId: string,
): Promise<{ grantId: string; userId: string } | null> {
  return sql.begin(async (tx) => {
    // FOR UPDATE : deux échanges simultanés du même code passent l'un après
    // l'autre ; le second voit `used_at` posé par le premier.
    const [row] = await tx`
      SELECT c.id, c.grant_id, c.used_at, c.expires_at <= now() AS expired,
             g.client_id, g.user_id, g.revoked_at
      FROM oauth_codes c JOIN oauth_grants g ON g.id = c.grant_id
      WHERE c.code_hash = ${codeHash(code)}
      FOR UPDATE OF c`;
    // Le code d'une autre application n'est pas consommé : elle ne l'a pas reçu.
    if (!row || row.client_id !== clientId) return null;
    if (row.used_at !== null) {
      await tx`
        UPDATE oauth_grants SET revoked_at = now()
        WHERE id = ${row.grant_id} AND revoked_at IS NULL`;
      return null;
    }
    if (row.expired || row.revoked_at !== null) return null;
    await tx`UPDATE oauth_codes SET used_at = now() WHERE id = ${row.id}`;
    return { grantId: row.grant_id as string, userId: row.user_id as string };
  });
}

/**
 * Vrai si l'accord existe, appartient bien à ce client, n'a pas été retiré, et
 * si l'application n'a pas été désactivée (`oauth:revoke`). Relu à CHAQUE requête
 * d'un jeton délégué (D42), comme la ligne `partners` (D39).
 */
export async function grantIsActive(
  sql: SQL,
  grantId: string,
  userId: string,
): Promise<boolean> {
  const [row] = await sql`
    SELECT 1 FROM oauth_grants g JOIN oauth_clients c ON c.id = g.client_id
    WHERE g.id = ${grantId} AND g.user_id = ${userId}
      AND g.revoked_at IS NULL AND c.revoked_at IS NULL`;
  return row !== undefined;
}

export type GrantRow = {
  id: string;
  app_name: string;
  scope: "orders:read";
  created_at: Date;
};

/**
 * Les accords ACTIFS d'un client, du plus récent au plus ancien (D42) : un par
 * application au plus (`grantWithCode` réutilise l'accord actif), et rien pour une
 * application désactivée, dont les jetons sont de toute façon refusés. 100 lignes
 * suffisent donc tant que moins de 100 applications sont enregistrées : elles ne
 * le sont que par un script d'administration local.
 */
export function activeGrants(sql: SQL, userId: string): Promise<GrantRow[]> {
  return sql`
    SELECT g.id, c.name AS app_name, g.scope, g.created_at
    FROM oauth_grants g JOIN oauth_clients c ON c.id = g.client_id
    WHERE g.user_id = ${userId} AND g.revoked_at IS NULL
      AND c.revoked_at IS NULL
    ORDER BY g.id DESC
    LIMIT 100`;
}

/**
 * Le client retire SON accord : `revoked_at` est posé, rien d'autre ne change
 * (ni ses autres accords, ni la clé de signature). La ligne est gardée : on sait à
 * qui l'accès avait été donné, et quand il a été retiré. L'accord d'un autre
 * client est « inconnu » : la condition `user_id` est dans la requête (D24).
 */
export async function revokeGrant(
  sql: SQL,
  userId: string,
  grantId: string,
): Promise<"revoked" | "already_revoked" | "unknown"> {
  const [revoked] = await sql`
    UPDATE oauth_grants SET revoked_at = now()
    WHERE id = ${grantId} AND user_id = ${userId} AND revoked_at IS NULL
    RETURNING id`;
  if (revoked) return "revoked";
  const [known] = await sql`
    SELECT 1 FROM oauth_grants WHERE id = ${grantId} AND user_id = ${userId}`;
  return known ? "already_revoked" : "unknown";
}

/**
 * Désactive une application (`bun run oauth:revoke`, revue de la PR #27) : sa page,
 * son échange de code et TOUS ses jetons sont refusés dès la requête suivante. Les
 * accords des clients ne sont pas modifiés : c'est la ligne de l'application qui
 * est relue. Rien ne la réactive (enregistrer une nouvelle application).
 */
export async function revokeClient(
  sql: SQL,
  clientId: string,
): Promise<"revoked" | "already_revoked" | "unknown"> {
  const [revoked] = await sql`
    UPDATE oauth_clients SET revoked_at = now()
    WHERE id = ${clientId} AND revoked_at IS NULL
    RETURNING id`;
  if (revoked) return "revoked";
  const [known] = await sql`SELECT 1 FROM oauth_clients WHERE id = ${clientId}`;
  return known ? "already_revoked" : "unknown";
}
