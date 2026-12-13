import type { SQL } from "bun";
import { Hono } from "hono";
import { type Env, operation } from "../http";
import { orderPage, type PageParams } from "./orders";

/** Routes réservées à l'admin. Le rôle est contrôlé par operation() (x-roles). */
export function adminRoutes(sql: SQL) {
  const app = new Hono<Env>();

  app.get(
    "/orders",
    operation<PageParams>("adminListOrders", async (c, params) => {
      // Toutes les commandes : c'est la seule route dont le périmètre est « tout ».
      return c.json(await orderPage(sql, params, sql`true`), 200);
    }),
  );

  return app;
}
