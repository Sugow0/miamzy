import { SQL } from "bun";
import { createApp } from "../src/app";
import { type AuthConfig, type Role, signAccessToken } from "../src/auth";
import type { LoginGuardConfig } from "../src/login-guard";
import type { RateLimitConfig } from "../src/rate-limit";

export const sql = new SQL(process.env.TEST_DATABASE_URL as string);

/** Valeurs sensibles du jeu d'essai : aucune réponse de l'API ne doit les contenir. */
export const SECRETS = {
  email: "lea.secret@example.test",
  phone: "+33611223344",
  hash: "$argon2$secret-hash-value",
};

/** Clé de signature des tests : propre aux tests, jamais celle du .env. */
export const TEST_AUTH: AuthConfig = {
  secret: "cle-de-test-uniquement-0123456789abcdef",
  ttlSeconds: 900,
};

export const tokenFor = (userId: string, role: Role = "client") =>
  signAccessToken({ userId, role }, TEST_AUTH);

// Jeton envoyé par défaut par client() : celui de l'utilisateur de makeWorld().
// Les tests du TP 1 agissent ainsi en son nom sans rien changer à leurs appels.
// Remis à zéro par resetDb() : aucun état ne survit d'un test à l'autre.
let defaultToken: string | null = null;

export async function resetDb() {
  defaultToken = null;
  await sql`TRUNCATE payments, order_items, orders, dishes, partners, oauth_codes, oauth_grants, oauth_clients, restaurants, users, promo_codes`;
}

export type World = {
  userId: string;
  restaurantId: string;
  dishA: { id: string; priceCents: number };
  dishB: { id: string; priceCents: number };
};

/** 1 utilisateur (avec des données sensibles), 1 restaurant, 2 plats (10,00 € et 4,50 €). */
export async function makeWorld(): Promise<World> {
  const [user] = await sql`
    INSERT INTO users (first_name, email, phone, password_hash)
    VALUES ('Léa', ${SECRETS.email}, ${SECRETS.phone}, ${SECRETS.hash}) RETURNING id`;
  const [restaurant] =
    await sql`INSERT INTO restaurants (name) VALUES ('Chez Test') RETURNING id`;
  const [a] = await sql`
    INSERT INTO dishes (restaurant_id, name, price_cents) VALUES (${restaurant.id}, 'Plat A', 1000) RETURNING id`;
  const [b] = await sql`
    INSERT INTO dishes (restaurant_id, name, price_cents) VALUES (${restaurant.id}, 'Plat B', 450) RETURNING id`;
  defaultToken = await tokenFor(user.id, "client");
  return {
    userId: user.id,
    restaurantId: restaurant.id,
    dishA: { id: a.id, priceCents: 1000 },
    dishB: { id: b.id, priceCents: 450 },
  };
}

let userCount = 0;

/** Un compte de plus, du rôle demandé, avec son jeton (sans données sensibles réelles). */
export async function makeUser(role: Role = "client", firstName = "Autre") {
  userCount++;
  const [user] = await sql`
    INSERT INTO users (first_name, email, phone, password_hash, role)
    VALUES (${firstName}, ${`compte${userCount}@example.test`}, '+33600000100', 'x', ${role})
    RETURNING id`;
  return { id: user.id as string, token: await tokenFor(user.id, role) };
}

/** Application complète, limite de débit très large sauf si le test la resserre. */
export function makeApp(
  rateLimit: Partial<RateLimitConfig> = {},
  db: SQL = sql,
  loginGuard: Partial<LoginGuardConfig> = {},
) {
  return createApp(db, {
    auth: TEST_AUTH,
    loginGuard,
    rateLimit: {
      capacity: 100_000,
      refillPerSec: 100_000,
      trustProxy: true,
      ...rateLimit,
    },
  });
}

type CallInit = {
  method?: string;
  json?: unknown;
  raw?: string;
  headers?: Record<string, string>;
  ip?: string;
  /** Jeton à envoyer. Absent : celui de makeWorld(). `null` : appel anonyme. */
  token?: string | null;
};

export function client(app = makeApp()) {
  return async (path: string, init: CallInit = {}) => {
    const headers: Record<string, string> = { ...init.headers };
    if (init.json !== undefined) headers["content-type"] = "application/json";
    if (init.ip) headers["x-forwarded-for"] = init.ip;
    const token = init.token === undefined ? defaultToken : init.token;
    if (token) headers.authorization = `Bearer ${token}`;
    const hasBody = init.json !== undefined || init.raw !== undefined;
    const res = await app.request(path, {
      method: init.method ?? (hasBody ? "POST" : "GET"),
      headers,
      body:
        init.raw ??
        (init.json !== undefined ? JSON.stringify(init.json) : undefined),
    });
    const text = await res.text();
    return {
      status: res.status,
      headers: res.headers,
      text,
      body: text ? JSON.parse(text) : null,
    };
  };
}

export type Call = ReturnType<typeof client>;

export async function createOrder(
  call: Call,
  w: World,
  options: {
    promoCode?: string;
    items?: { dishId: string; quantity: number }[];
    /** Client qui commande. Absent : l'utilisateur de makeWorld(). */
    token?: string;
  } = {},
) {
  return call("/v1/orders", {
    token: options.token,
    json: {
      restaurantId: w.restaurantId,
      items: options.items ?? [
        { dishId: w.dishA.id, quantity: 2 },
        { dishId: w.dishB.id, quantity: 1 },
      ],
      ...(options.promoCode !== undefined && { promoCode: options.promoCode }),
    },
  });
}

/** Forme exacte d'une erreur : error.code, error.message, error.details, rien d'autre. */
export function isErrorShape(body: unknown): boolean {
  const b = body as { error?: Record<string, unknown> };
  if (!b || typeof b !== "object" || Object.keys(b).join() !== "error")
    return false;
  const keys = Object.keys(b.error ?? {})
    .sort()
    .join();
  return keys === "code,details,message" && Array.isArray(b.error?.details);
}

/** Compte les appels à la base : sert à prouver qu'une requête refusée n'y touche pas. */
export function countingSql(real: SQL) {
  let calls = 0;
  const proxy = new Proxy(real as unknown as (...a: unknown[]) => unknown, {
    apply(target, thisArg, args) {
      calls++;
      return Reflect.apply(target, thisArg, args);
    },
    get(target, prop, receiver) {
      if (prop === "begin") {
        return (...args: unknown[]) => {
          calls++;
          return (target as unknown as SQL).begin(...(args as [never]));
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  return { sql: proxy as unknown as SQL, calls: () => calls };
}

/**
 * Empreinte de TOUTE la base de test (bloc 2, étape 11, D40) : pour chaque table,
 * son nombre de lignes et une md5 de son contenu trié. Un test d'attaque la prend
 * avant et après : identique, rien n'a été écrit, ni dans la table visée ni ailleurs.
 * La liste des tables est lue dans la base : une table ajoutée demain est comptée.
 */
export async function dbFingerprint(): Promise<Record<string, string>> {
  const tables: { name: string }[] = await sql`
    SELECT table_name AS name FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
      AND table_name <> '_prisma_migrations'
    ORDER BY table_name`;
  const fingerprint: Record<string, string> = {};
  for (const { name } of tables) {
    // sql(name) : nom de table échappé comme identifiant, jamais collé en texte.
    const [row] = await sql`
      SELECT count(*)::int AS n,
             md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS h
      FROM ${sql(name)} t`;
    fingerprint[name] = `${row.n} lignes, ${row.h}`;
  }
  return fingerprint;
}
