import { type Server, SQL } from "bun";
import { createApp } from "./app";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL manquant (voir .env.example).");
  process.exit(1);
}

// Aucune valeur par défaut pour la clé de signature : sans elle, on ne démarre pas.
const secret = process.env.JWT_SECRET;
if (!secret) {
  console.error("JWT_SECRET manquant (voir .env.example).");
  process.exit(1);
}

const app = createApp(new SQL(url), { auth: { secret, ttlSeconds: 900 } });

export default {
  port: Number(process.env.PORT ?? 3000),
  // `server` donne accès à l'IP de la connexion (clé du limiteur).
  fetch: (request: Request, server: Server<unknown>) =>
    app.fetch(request, { server }),
};
