// Partenaires en lecture seule (bloc 2, étape 10, D37 à D39). Utilisé par les
// scripts d'administration (`apps/api/scripts/partner-*.ts`) et par les tests :
// aucune route de l'API n'émet ni ne révoque un jeton partenaire.

import type { SQL } from "bun";
import { signPartnerToken } from "./auth";

/**
 * Crée la ligne `partners` et signe son jeton. Le jeton n'est stocké nulle part :
 * c'est la ligne (son id, son `revoked_at`) qui permet de le retirer (D39).
 * Restaurant inconnu : null, rien n'est écrit.
 */
export async function issuePartner(
  sql: SQL,
  name: string,
  restaurantId: string,
  secret: string,
): Promise<{ partnerId: string; token: string } | null> {
  // INSERT … SELECT : la ligne n'est créée que si le restaurant existe.
  const [row] = await sql`
    INSERT INTO partners (name, restaurant_id)
    SELECT ${name}, id FROM restaurants WHERE id = ${restaurantId}
    RETURNING id, restaurant_id`;
  if (!row) return null;
  // On signe l'id tel que la base le renvoie (forme canonique, en minuscules),
  // pas tel qu'il a été tapé : `ABC…` et `abc…` sont le même restaurant.
  const token = await signPartnerToken(
    { partnerId: row.id, restaurantId: row.restaurant_id },
    secret,
  );
  return { partnerId: row.id, token };
}

/** Vrai si le partenaire existe et n'a pas été révoqué. Relu à chaque requête (D39). */
export async function partnerIsActive(
  sql: SQL,
  partnerId: string,
): Promise<boolean> {
  const [row] = await sql`
    SELECT 1 FROM partners WHERE id = ${partnerId} AND revoked_at IS NULL`;
  return row !== undefined;
}

/**
 * Retire l'accès d'UN partenaire : `revoked_at` est posé, rien d'autre ne change
 * (ni la clé de signature, ni les autres partenaires, ni les comptes). La ligne est
 * gardée : on sait à qui l'accès avait été donné, et quand il a été retiré.
 */
export async function revokePartner(
  sql: SQL,
  partnerId: string,
): Promise<"revoked" | "already_revoked" | "unknown"> {
  const [revoked] = await sql`
    UPDATE partners SET revoked_at = now()
    WHERE id = ${partnerId} AND revoked_at IS NULL
    RETURNING id`;
  if (revoked) return "revoked";
  const [known] = await sql`SELECT 1 FROM partners WHERE id = ${partnerId}`;
  return known ? "already_revoked" : "unknown";
}
