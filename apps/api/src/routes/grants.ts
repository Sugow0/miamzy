import type { SQL } from "bun";
import { Hono } from "hono";
import type { components } from "../api";
import { notFound } from "../errors";
import { type Env, operation } from "../http";
import { activeGrants, type GrantRow, revokeGrant } from "../oauth";

type Grant = components["schemas"]["Grant"];
type GrantList = components["schemas"]["GrantList"];

const toGrant = (row: GrantRow): Grant => ({
  id: row.id,
  appName: row.app_name,
  scope: row.scope,
  createdAt: row.created_at.toISOString(),
});

// Le client n'agit que sur SES accords : l'id d'un autre est introuvable, comme
// un compte qui n'existe pas (D24). En minuscules : un UUID n'a pas de casse.
const userNotFound = () =>
  notFound("USER_NOT_FOUND", "Aucun utilisateur ne porte cet identifiant.");

/** Le client liste et retire ses accords (bloc 2, étape 12, D42). Rôle `client` : operation(). */
export function grantsRoutes(sql: SQL) {
  const app = new Hono<Env>();

  app.get(
    "/:id/grants",
    operation<{ id: string }>("listGrants", async (c, { id }, auth) => {
      if (id.toLowerCase() !== auth.userId) throw userNotFound();
      const body: GrantList = {
        data: (await activeGrants(sql, auth.userId)).map(toGrant),
      };
      return c.json(body, 200);
    }),
  );

  app.delete(
    "/:id/grants/:grantId",
    operation<{ id: string; grantId: string }>(
      "revokeGrant",
      async (c, { id, grantId }, auth) => {
        if (id.toLowerCase() !== auth.userId) throw userNotFound();
        // L'accord d'un autre client et un accord inconnu : même réponse.
        if ((await revokeGrant(sql, auth.userId, grantId)) === "unknown") {
          throw notFound(
            "GRANT_NOT_FOUND",
            "Aucun accord ne porte cet identifiant.",
          );
        }
        // Retiré maintenant ou déjà retiré : le client obtient ce qu'il voulait.
        return c.body(null, 204);
      },
    ),
  );

  return app;
}
