import { beforeEach, describe, expect, test } from "bun:test";
import {
  client,
  isErrorShape,
  makeUser,
  makeWorld,
  resetDb,
  sql,
} from "./helpers";

// Étape 8 du bloc 2 : une recherche sans injection. `q` est un paramètre de la
// requête SQL, jamais du texte collé dedans ; `%`, `_` et `\` sont cherchés comme
// des caractères ordinaires.

// En plus de « Chez Test » (makeWorld) : 3 pizzerias, et des noms qui contiennent
// les caractères spéciaux de LIKE, pour les témoins positifs.
const NAMES = [
  "Pizza Napoli",
  "Pizzeria Bella",
  "La Bonne Pizza",
  "Sushi Kaze",
  "100% Bio",
  "Bar_Tabac",
  "Back\\Slash",
];
const TOTAL = NAMES.length + 1;

const call = client();
const search = (q: string, token?: string | null) =>
  call(`/v1/restaurants?${new URLSearchParams({ q })}`, { token });
const names = (body: { data: { name: string }[] }) =>
  body.data.map((r) => r.name);
const countRestaurants = async () =>
  (await sql`SELECT count(*)::int AS n FROM restaurants`)[0].n as number;

beforeEach(async () => {
  await resetDb();
  await makeWorld();
  await sql`INSERT INTO restaurants ${sql(NAMES.map((name) => ({ name })))}`;
});

describe("recherche de restaurants par nom (bloc 2, étape 8)", () => {
  test("?q=piz renvoie les 3 pizzerias, triées par nom, avec seulement id et name", async () => {
    const res = await search("piz");
    expect(res.status).toBe(200);
    expect(Object.keys(res.body)).toEqual(["data"]);
    expect(names(res.body)).toEqual([
      "La Bonne Pizza",
      "Pizza Napoli",
      "Pizzeria Bella",
    ]);
    for (const r of res.body.data) {
      expect(Object.keys(r).sort()).toEqual(["id", "name"]);
    }
  });

  test("la casse ne compte pas : PIZ et pIz trouvent les mêmes restaurants que piz", async () => {
    const lower = names((await search("piz")).body);
    expect(names((await search("PIZ")).body)).toEqual(lower);
    expect(names((await search("pIz")).body)).toEqual(lower);
  });

  test("?q=' OR '1'='1 renvoie 0 résultat, pas toute la table", async () => {
    const res = await search("' OR '1'='1");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ data: [] });
    // Témoin : la table n'est pas vide, une recherche ordinaire trouve bien.
    expect(await countRestaurants()).toBe(TOTAL);
    expect((await search("sushi")).body.data).toHaveLength(1);
  });

  test("une tentative de DROP TABLE n'est que du texte cherché : 0 résultat, table intacte", async () => {
    const res = await search("x'; DROP TABLE restaurants; --");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ data: [] });
    expect(await countRestaurants()).toBe(TOTAL);
  });

  test("?q=%% ne renvoie pas toute la table : % est un caractère ordinaire", async () => {
    expect((await search("%%")).body).toEqual({ data: [] });
    // Témoin : le signe pour cent est bien cherché tel quel.
    expect(names((await search("0%")).body)).toEqual(["100% Bio"]);
  });

  test("?q=__ ne renvoie pas toute la table : _ est un caractère ordinaire", async () => {
    expect((await search("__")).body).toEqual({ data: [] });
    // Témoin : le soulignement est bien cherché tel quel.
    expect(names((await search("r_")).body)).toEqual(["Bar_Tabac"]);
  });

  test("la barre oblique inverse est cherchée telle quelle", async () => {
    expect(names((await search("k\\S")).body)).toEqual(["Back\\Slash"]);
    expect((await search("\\\\")).body).toEqual({ data: [] });
  });

  test("20 résultats au plus", async () => {
    await sql`INSERT INTO restaurants ${sql(
      Array.from({ length: 25 }, (_, i) => ({ name: `Pizza ${i}` })),
    )}`;
    const res = await search("pizza");
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(20);
  });

  test("q absent, trop court ou trop long : 400 INVALID_PARAMETER sur q", async () => {
    const cases = [
      await call("/v1/restaurants"),
      await search("p"),
      await search("p".repeat(51)),
    ];
    for (const res of cases) {
      expect(res.status).toBe(400);
      expect(isErrorShape(res.body)).toBe(true);
      expect(res.body.error.code).toBe("INVALID_PARAMETER");
      expect(res.body.error.details[0].field).toBe("q");
    }
    // Témoin : 2 et 50 caractères sont acceptés.
    expect((await search("pi")).status).toBe(200);
    expect((await search("p".repeat(50))).status).toBe(200);
  });

  test("un caractère NUL dans q donne 400, jamais 500", async () => {
    const res = await search("pi\u0000za");
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_PARAMETER");
  });

  test("sans jeton : 401 ; livreur et admin : 200", async () => {
    const anonymous = await search("piz", null);
    expect(anonymous.status).toBe(401);
    expect(anonymous.body.error.code).toBe("UNAUTHENTICATED");
    for (const role of ["courier", "admin"] as const) {
      const user = await makeUser(role);
      const res = await search("piz", user.token);
      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(3);
    }
  });
});
