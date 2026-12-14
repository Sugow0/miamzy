import { type Server, SQL } from "bun";
import { createApp } from "./app";
import { parseJwtSecret, parseTtlSeconds } from "./auth";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL manquant (voir .env.example).");
  process.exit(1);
}

// Aucune valeur par défaut pour la clé de signature : sans elle, ou trop courte
// (moins de 32 caractères), on ne démarre pas.
let secret: string;
try {
  secret = parseJwtSecret(process.env.JWT_SECRET);
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}

// Durée de vie configurable (pour tester l'expiration sans attendre 15 minutes),
// mais jamais au-delà de 15 minutes : une valeur hors bornes empêche le démarrage.
let ttlSeconds: number;
try {
  ttlSeconds = parseTtlSeconds(process.env.JWT_TTL_SECONDS);
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}

const app = createApp(new SQL(url), { auth: { secret, ttlSeconds } });

export default {
  port: Number(process.env.PORT ?? 3000),
  // `server` donne accès à l'IP de la connexion (clé du limiteur).
  fetch: (request: Request, server: Server<unknown>) =>
    app.fetch(request, { server }),
};
