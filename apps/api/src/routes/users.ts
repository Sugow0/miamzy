import type { SQL } from "bun";
import { Hono } from "hono";
import type { components } from "../api";
import { ApiError, notFound } from "../errors";
import { type Env, operation, publicOperation, readBody } from "../http";
import { hashPassword } from "../passwords";

type User = components["schemas"]["User"];
type CreateUserRequest = components["schemas"]["CreateUserRequest"];
type UpdateUserRequest = components["schemas"]["UpdateUserRequest"];

type UserRow = { id: string; first_name: string; created_at: Date };

const toUser = (row: UserRow): User => ({
  id: row.id,
  firstName: row.first_name,
  createdAt: row.created_at.toISOString(),
});

export function usersRoutes(sql: SQL) {
  const app = new Hono<Env>();

  app.post(
    "/",
    // Publique par intention : on s'inscrit avant d'avoir un compte.
    publicOperation("createUser", async (c) => {
      // Le contrat refuse tout champ non prévu (dont `role`) avant d'arriver ici.
      const body = await readBody<CreateUserRequest>(c, "createUser");
      const passwordHash = await hashPassword(body.password);

      // Le rôle n'est jamais lu dans la requête : il vaut toujours 'client'.
      // ON CONFLICT plutôt que « chercher puis insérer » : deux inscriptions
      // simultanées avec le même e-mail ne peuvent pas passer toutes les deux.
      const [row]: UserRow[] = await sql`
        INSERT INTO users (first_name, email, phone, password_hash, role)
        VALUES (${body.firstName}, ${body.email.toLowerCase()}, ${body.phone}, ${passwordHash}, 'client')
        ON CONFLICT (email) DO NOTHING
        RETURNING id, first_name, created_at`;
      if (!row) {
        throw new ApiError(
          409,
          "EMAIL_TAKEN",
          "Un compte existe déjà avec cet e-mail.",
        );
      }

      c.header("Location", `/v1/users/${row.id}`);
      return c.json(toUser(row), 201);
    }),
  );

  app.get(
    "/:id",
    operation<{ id: string }>("getUser", async (c, { id }, auth) => {
      // Liste blanche de colonnes : email, téléphone et hash ne sont jamais lus.
      // Son propre profil, ou tous pour un admin : le profil d'un autre est
      // introuvable, exactement comme un compte qui n'existe pas (404, D24).
      const [row]: UserRow[] = await sql`
        SELECT id, first_name, created_at FROM users
        WHERE id = ${id} ${auth.role === "admin" ? sql`` : sql`AND id = ${auth.userId}`}`;
      if (!row) {
        throw notFound(
          "USER_NOT_FOUND",
          "Aucun utilisateur ne porte cet identifiant.",
        );
      }
      return c.json(toUser(row), 200);
    }),
  );

  app.patch(
    "/:id",
    operation<{ id: string }>("updateUser", async (c, { id }, auth) => {
      // Liste blanche par le contrat (D30) : seuls firstName et phone arrivent
      // ici. `role`, `email`, `password`… sont refusés en 422 avant le handler,
      // et rien dans ce code ne lit un autre champ du corps.
      const body = await readBody<UpdateUserRequest>(c, "updateUser");
      // L'id ne sert qu'à viser une ligne : la ligne modifiée est TOUJOURS
      // celle du jeton. Le profil d'un autre, admin compris, donne 404 (D24).
      const [row]: UserRow[] = await sql`
        UPDATE users SET
          first_name = COALESCE(${body.firstName ?? null}, first_name),
          phone = COALESCE(${body.phone ?? null}, phone)
        WHERE id = ${id} AND id = ${auth.userId}
        RETURNING id, first_name, created_at`;
      if (!row) {
        throw notFound(
          "USER_NOT_FOUND",
          "Aucun utilisateur ne porte cet identifiant.",
        );
      }
      return c.json(toUser(row), 200);
    }),
  );

  return app;
}
