import type { SQL } from "bun";
import { Hono } from "hono";
import { notFound } from "../errors";
import { type Env, operation } from "../http";
import { orderPage, type PageParams } from "./orders";

/**
 * Lecture seule pour une application autorisée par un client (bloc 2, étape 12,
 * D41). Rôle `delegate` et portée `orders:read` : contrôlés par operation().
 */
export function delegatedOrdersRoutes(sql: SQL) {
  const app = new Hono<Env>();

  app.get(
    "/:id/orders",
    operation<PageParams & { id: string }>(
      "listDelegatedOrders",
      async (c, { id, ...page }, auth) => {
        // Le client vient du jeton vérifié (D22), l'URL doit le désigner. Un
        // autre client est introuvable, exactement comme un compte qui n'existe
        // pas : on ne confirme pas son existence (D24). En minuscules : un UUID
        // n'est pas sensible à la casse.
        const owner = auth.ownerId;
        if (!owner || id.toLowerCase() !== owner) {
          throw notFound(
            "USER_NOT_FOUND",
            "Aucun utilisateur ne porte cet identifiant.",
          );
        }
        return c.json(await orderPage(sql, page, sql`user_id = ${owner}`), 200);
      },
    ),
  );

  return app;
}
