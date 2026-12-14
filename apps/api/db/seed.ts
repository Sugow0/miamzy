import { SQL } from "bun";
import { hashPassword } from "../src/passwords";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL manquant (voir .env.example).");
  process.exit(1);
}

// Le seed vide les tables : on refuse tout ce qui n'est pas une base locale.
const host = new URL(url).hostname;
if (host !== "localhost" && host !== "127.0.0.1") {
  console.error(
    `Refus : le seed vide les tables, et "${host}" n'est pas local.`,
  );
  process.exit(1);
}

// Mot de passe des comptes de démonstration : lu dans .env, jamais écrit dans le dépôt.
const demoPassword = process.env.DEMO_PASSWORD ?? "";
if (demoPassword.length < 12 || demoPassword.length > 128) {
  console.error(
    "DEMO_PASSWORD manquant ou invalide (12 à 128 caractères, voir .env.example).",
  );
  process.exit(1);
}

// Seuls ces comptes reçoivent un vrai mot de passe. Admin et livreur n'existent
// que par le seed : aucune route de l'API ne crée ni ne promeut un compte (D16).
const DEMO_ACCOUNTS = [
  "client1@miamzy.test",
  "client2@miamzy.test",
  "livreur@miamzy.test",
  "admin@miamzy.test",
];

const sql = new SQL(url);
try {
  const script = await Bun.file(new URL("./seed.sql", import.meta.url)).text();
  await sql.unsafe(script);

  // Un hachage par compte : chacun a son propre sel, donc un hash différent.
  for (const email of DEMO_ACCOUNTS) {
    const hash = await hashPassword(demoPassword);
    const updated =
      await sql`UPDATE users SET password_hash = ${hash} WHERE email = ${email} RETURNING id`;
    // Si seed.sql ne crée plus ce compte, on s'arrête : un compte de démo sans
    // mot de passe utilisable ne doit pas passer inaperçu.
    if (updated.length !== 1) {
      console.error(`Compte de démo introuvable dans seed.sql : ${email}`);
      process.exit(1);
    }
  }
  console.table(
    await sql`SELECT email, role, left(password_hash, 30) AS password_hash
              FROM users WHERE email IN ${sql(DEMO_ACCOUNTS)} ORDER BY role, email`,
  );

  const [counts] = await sql`
    SELECT (SELECT count(*) FROM restaurants)::int AS restaurants,
           (SELECT count(*) FROM dishes)::int      AS dishes,
           (SELECT count(*) FROM users)::int       AS users,
           (SELECT count(*) FROM orders)::int      AS orders,
           (SELECT count(*) FROM order_items)::int AS order_items,
           (SELECT count(*) FROM payments)::int    AS payments`;
  console.table(counts);
} finally {
  await sql.close();
}
