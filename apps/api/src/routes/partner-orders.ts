import type { SQL } from "bun";
import { Hono } from "hono";
import type { components } from "../api";
import { notFound } from "../errors";
import { type Env, operation } from "../http";
import { orderPage, type PageParams } from "./orders";

type Order = components["schemas"]["Order"];
type PartnerOrder = components["schemas"]["PartnerOrder"];
type PartnerOrderPage = components["schemas"]["PartnerOrderPage"];

/**
 * Liste blanche (D38) : une application de statistiques n'a pas besoin de savoir
 * qui commande ni qui livre. Ni `userId` ni `courierId` ; la remise vaut 0 sans
 * code promo (nouveau schéma, aucune ancienne app à ménager, voir D11).
 */
const toPartnerOrder = (order: Order): PartnerOrder => ({
  id: order.id,
  status: order.status,
  items: order.items,
  totalCents: order.totalCents,
  discountCents: order.discountCents ?? 0,
  currency: order.currency,
  createdAt: order.createdAt,
});

/** Lecture seule pour un partenaire (bloc 2, étape 10). Rôle et portée : operation(). */
export function partnerOrdersRoutes(sql: SQL) {
  const app = new Hono<Env>();

  app.get(
    "/:id/orders",
    operation<PageParams & { id: string }>(
      "listRestaurantOrders",
      async (c, { id, ...page }, auth) => {
        // Le restaurant vient du jeton vérifié (D22), l'URL doit le désigner.
        // Un autre restaurant est introuvable, exactement comme un restaurant
        // qui n'existe pas : on ne confirme pas son existence (D24).
        // En minuscules : un UUID n'est pas sensible à la casse (revue PR #25).
        if (id.toLowerCase() !== auth.restaurantId?.toLowerCase()) {
          throw notFound(
            "RESTAURANT_NOT_FOUND",
            "Aucun restaurant ne porte cet identifiant.",
          );
        }
        const result = await orderPage(
          sql,
          page,
          sql`restaurant_id = ${auth.restaurantId}`,
        );
        const body: PartnerOrderPage = {
          data: result.data.map(toPartnerOrder),
          nextCursor: result.nextCursor,
        };
        return c.json(body, 200);
      },
    ),
  );

  return app;
}
