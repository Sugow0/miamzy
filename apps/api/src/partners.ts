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
    RETURNING id`;
  if (!row) return null;
  const token = await signPartnerToken(
    { partnerId: row.id, restaurantId },
    secret,
  );
  return { partnerId: row.id, token };
}
