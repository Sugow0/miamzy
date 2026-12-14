import type { SQL } from "bun";
import { Hono } from "hono";
import type { components } from "../api";
import { type Env, operation } from "../http";

type Restaurant = components["schemas"]["Restaurant"];
type RestaurantList = components["schemas"]["RestaurantList"];

type RestaurantRow = { id: string; name: string };

const toRestaurant = (row: RestaurantRow): Restaurant => ({
  id: row.id,
  name: row.name,
});

/**
 * Motif LIKE « contient q ». Dans un motif LIKE, `%` (n'importe quelle suite) et
 * `_` (n'importe quel caractère) sont des jokers, et `\` est le caractère
 * d'échappement par défaut de PostgreSQL. On les échappe tous les trois : le
 * client cherche du texte, il ne fournit pas un motif. Sans cela, `q=%` ne serait
 * pas une injection SQL (la valeur reste un paramètre), mais il renverrait quand
 * même toute la table.
 */
export function containsPattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

export function restaurantsRoutes(sql: SQL) {
  const app = new Hono<Env>();

  app.get(
    "/",
    operation<{ q: string }>("searchRestaurants", async (c, { q }) => {
      // `q` est déjà validé par le contrat (2 à 50 caractères, aucun caractère de
      // contrôle). Il est envoyé à la base comme PARAMÈTRE du gabarit sql`...` :
      // la base le reçoit séparément du texte de la requête, il ne peut donc
      // jamais devenir du SQL, quoi qu'il contienne (`' OR '1'='1`).
      const rows: RestaurantRow[] = await sql`
        SELECT id, name FROM restaurants
        WHERE name ILIKE ${containsPattern(q)}
        ORDER BY name, id
        LIMIT 20`;
      const body: RestaurantList = { data: rows.map(toRestaurant) };
      return c.json(body, 200);
    }),
  );

  return app;
}
