import { type Server, SQL } from "bun";
import { createApp } from "./app";
import { MAX_TTL_SECONDS } from "./auth";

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

// Durée de vie configurable (pour tester l'expiration sans attendre 15 minutes),
// mais jamais au-delà de 15 minutes : une valeur hors bornes empêche le démarrage.
const ttlSeconds = Number(process.env.JWT_TTL_SECONDS ?? MAX_TTL_SECONDS);
if (
  !Number.isInteger(ttlSeconds) ||
  ttlSeconds < 1 ||
  ttlSeconds > MAX_TTL_SECONDS
) {
  console.error(
    `JWT_TTL_SECONDS doit être un entier de 1 à ${MAX_TTL_SECONDS}.`,
  );
  process.exit(1);
}

const app = createApp(new SQL(url), { auth: { secret, ttlSeconds } });

export default {
  port: Number(process.env.PORT ?? 3000),
  // `server` donne accès à l'IP de la connexion (clé du limiteur).
  fetch: (request: Request, server: Server<unknown>) =>
    app.fetch(request, { server }),
};
