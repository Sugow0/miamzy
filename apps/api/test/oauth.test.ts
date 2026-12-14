import { beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Hono } from "hono";
import { decode, sign } from "hono/jwt";
import { DELEGATE_TTL_SECONDS } from "../src/auth";
import { checkResponseMediaType } from "../src/contract";
import { contractGuard, type Env } from "../src/http";
import {
  codeHash,
  grantWithCode,
  redirectUriProblem,
  registerClient,
  revokeClient,
} from "../src/oauth";
import { issuePartner } from "../src/partners";
import { hashPassword } from "../src/passwords";
import {
  type Call,
  client,
  createOrder,
  isErrorShape,
  makeApp,
  makeUser,
  makeWorld,
  resetDb,
  SECRETS,
  sql,
  TEST_AUTH,
  type World,
} from "./helpers";

// Bloc 2, étape 12 (bonus) : l'écran d'autorisation. Le client donne lui-même
// son accord à une application, qui reçoit un jeton limité à ses commandes
// (D41), et le client peut le retirer (D42).

const REDIRECT = "https://stats.example/retour";
const PASSWORD = "mot-de-passe-de-test-12";
const UNKNOWN = "01900000-0000-7000-8000-000000000000";

let w: World;
let app: ReturnType<typeof makeApp>;
let call: Call;
let stats: { clientId: string; clientSecret: string };

beforeEach(async () => {
  await resetDb();
  w = await makeWorld();
  // Une application par test : son garde anti force brute part de zéro.
  app = makeApp();
  call = client(app);
  // Léa (makeWorld) reçoit un vrai mot de passe : la page le vérifie.
  await sql`UPDATE users SET password_hash = ${await hashPassword(PASSWORD)} WHERE id = ${w.userId}`;
  stats = await registerClient(sql, "Stats Repas", REDIRECT);
});

const count = async (
  table: "orders" | "payments" | "oauth_grants" | "oauth_codes",
) => (await sql`SELECT count(*)::int AS n FROM ${sql(table)}`)[0].n as number;

type Raw = { status: number; headers: Headers; text: string };

/** Requête brute (page HTML ou JSON), sans suivre les redirections. */
async function send(
  path: string,
  init: RequestInit = {},
  ip = "10.0.0.1",
): Promise<Raw> {
  const headers = new Headers(init.headers);
  headers.set("x-forwarded-for", ip);
  const res = await app.request(path, { ...init, headers, redirect: "manual" });
  return { status: res.status, headers: res.headers, text: await res.text() };
}

const json = (res: Raw) => JSON.parse(res.text);

const formBody = (fields: Record<string, string>): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams(fields).toString(),
});

/** Adresse de la page, telle que l'application y envoie le client. */
const pageUrl = (change: Record<string, string> = {}) =>
  `/v1/oauth/authorize?${new URLSearchParams({
    client_id: stats.clientId,
    redirect_uri: REDIRECT,
    state: "etat-123",
    scope: "orders:read",
    ...change,
  })}`;

/** Le formulaire de la page, envoyé par le navigateur (Autoriser, par défaut). */
const consent = (change: Record<string, string> = {}, ip?: string) =>
  send(
    "/v1/oauth/authorize",
    formBody({
      client_id: stats.clientId,
      redirect_uri: REDIRECT,
      state: "etat-123",
      scope: "orders:read",
      decision: "allow",
      email: SECRETS.email,
      password: PASSWORD,
      ...change,
    }),
    ip,
  );

/** Le client autorise : le code reçu dans l'adresse de retour. */
async function authorize(change: Record<string, string> = {}) {
  const res = await consent(change);
  expect(res.status).toBe(302);
  return new URL(res.headers.get("location") as string).searchParams.get(
    "code",
  ) as string;
}

/** Le serveur de l'application échange le code (RFC 6749, 4.1.3). */
const exchange = (change: Record<string, string>) =>
  send(
    "/v1/oauth/token",
    formBody({
      grant_type: "authorization_code",
      redirect_uri: REDIRECT,
      client_id: stats.clientId,
      client_secret: stats.clientSecret,
      code: "",
      ...change,
    }),
  );

/** Tout le parcours : le jeton délégué que l'application obtient. */
async function delegateToken(change: Record<string, string> = {}) {
  const res = await exchange({ code: await authorize(change) });
  expect(res.status).toBe(200);
  return json(res).access_token as string;
}

/** Un jeton signé avec la clé des tests, au contenu choisi par le test. */
const signed = (payload: Record<string, unknown>) => {
  const now = Math.floor(Date.now() / 1000);
  return sign(
    { iat: now, exp: now + 600, ...payload },
    TEST_AUTH.secret,
    "HS256",
  );
};

/** Un compte de ce rôle avec un vrai mot de passe (la page le vérifie). */
async function accountWithPassword(role: "courier" | "admin", email: string) {
  await sql`
    INSERT INTO users (first_name, email, phone, password_hash, role)
    VALUES ('Compte', ${email}, '+33600000200', ${await hashPassword(PASSWORD)}, ${role})`;
}

describe("la page d'autorisation (D41)", () => {
  test("la page : 200, le nom de l'application, Refuser et Autoriser, en-têtes anti-clickjacking et sans cache", async () => {
    const res = await send(pageUrl());
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toStartWith("text/html");
    expect(res.text).toContain(
      "<strong>Stats Repas</strong> souhaite lire vos commandes",
    );
    expect(res.text).toContain(">Refuser</button>");
    expect(res.text).toContain(">Autoriser</button>");
    expect(res.text).toContain('name="state" value="etat-123"');
    expect(res.text).toContain('type="password"');
    // Aucune ligne de script : la page n'en a pas besoin, et la CSP n'en permet pas.
    expect(res.text).not.toContain("<script");

    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("form-action 'self' https://stats.example;");
    expect(csp).toMatch(/style-src 'sha256-[A-Za-z0-9+/]+=*'/);
    expect(csp).not.toContain("unsafe-inline");
  });

  test("tout texte inséré est échappé : un nom d'application <script> n'apparaît jamais brut", async () => {
    const evil = await registerClient(
      sql,
      '<script>alert("pirate")</script>',
      REDIRECT,
    );
    const page = await send(
      pageUrl({
        client_id: evil.clientId,
        state: '"><script>alert(2)</script>',
      }),
    );
    expect(page.status).toBe(200);
    expect(page.text).not.toContain("<script");
    // Témoin : le nom est bien là, échappé (sinon le test passerait sans lui).
    expect(page.text).toContain("&lt;script&gt;alert(&quot;pirate&quot;)");
    expect(page.text).toContain('value="&quot;&gt;&lt;script&gt;alert(2)');

    // L'e-mail tapé est réaffiché après un échec : échappé lui aussi.
    const retry = await consent({
      client_id: evil.clientId,
      email: '"><script>alert(3)</script>',
      password: "faux",
    });
    expect(retry.status).toBe(401);
    expect(retry.text).not.toContain("<script");
    expect(retry.text).toContain("&lt;script&gt;alert(3)");
  });

  test("application inconnue ou adresse de retour modifiée : page d'erreur 400, sans redirection", async () => {
    const cases = [
      pageUrl({ client_id: UNKNOWN }),
      pageUrl({ redirect_uri: "https://evil.example/retour" }),
      pageUrl({ redirect_uri: `${REDIRECT}/` }),
      pageUrl({ redirect_uri: `${REDIRECT}?vers=https://evil.example` }),
      pageUrl({ redirect_uri: "https://stats.example.evil.example/retour" }),
    ];
    for (const url of cases) {
      const res = await send(url);
      expect(res.status).toBe(400);
      expect(res.headers.get("location")).toBeNull();
      expect(res.headers.get("content-type")).toStartWith("text/html");
      expect(res.text).toContain("Demande d'autorisation invalide");
      expect(res.text).not.toContain("<form");
      expect(res.text).not.toContain("evil.example");
    }
    // Le formulaire revérifie : champ caché modifié, ni accord ni redirection,
    // que le client autorise ou refuse.
    for (const decision of ["allow", "deny"]) {
      const res = await consent({
        redirect_uri: "https://evil.example/retour",
        decision,
      });
      expect(res.status).toBe(400);
      expect(res.headers.get("location")).toBeNull();
    }
    expect(await count("oauth_grants")).toBe(0);
  });

  test("Refuser : retour vers l'application avec error=access_denied et le même state, aucun accord", async () => {
    const res = await consent({ decision: "deny", email: "", password: "" });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(
      `${REDIRECT}?error=access_denied&state=etat-123`,
    );
    expect(await count("oauth_grants")).toBe(0);
    expect(await count("oauth_codes")).toBe(0);
  });

  test("mauvais mot de passe ou compte inconnu : la page revient (401), même message, aucun code, aucune redirection", async () => {
    const wrong = await consent({ password: "pas-le-bon-mot-de-passe" });
    const unknown = await consent({ email: "personne@example.test" });
    for (const res of [wrong, unknown]) {
      expect(res.status).toBe(401);
      expect(res.headers.get("location")).toBeNull();
      expect(res.text).toContain("E-mail ou mot de passe incorrect.");
      expect(res.text).toContain("<form");
      expect(res.text).not.toContain("pas-le-bon-mot-de-passe");
    }
    expect(await count("oauth_grants")).toBe(0);
    expect(await count("oauth_codes")).toBe(0);
  });

  test("les échecs sur la page et sur POST /v1/tokens s'additionnent : même garde anti force brute", async () => {
    const login = (password: string) =>
      call("/v1/tokens", {
        token: null,
        ip: "10.0.0.1",
        json: { email: SECRETS.email, password },
      });
    // 3 échecs à la connexion, 2 sur la page : 5 sur le même compte.
    for (let i = 0; i < 3; i++) expect((await login("faux")).status).toBe(401);
    for (let i = 0; i < 2; i++) {
      expect((await consent({ password: "faux" })).status).toBe(401);
    }
    // Bloqué des deux côtés, même avec le bon mot de passe.
    const page = await consent();
    expect(page.status).toBe(429);
    expect(page.headers.get("retry-after")).toBe("900");
    expect(page.headers.get("location")).toBeNull();
    expect(page.text).toContain("Trop d&#39;échecs de connexion");
    const token = await login(PASSWORD);
    expect(token.status).toBe(429);
    expect(token.body.error.code).toBe("LOGIN_LOCKED");
    expect(await count("oauth_grants")).toBe(0);
  });

  test("Autoriser avec le bon mot de passe : 302 vers l'application avec un code et le même state ; l'accord et le code en base", async () => {
    const res = await consent();
    expect(res.status).toBe(302);
    const back = new URL(res.headers.get("location") as string);
    expect(`${back.origin}${back.pathname}`).toBe(REDIRECT);
    expect([...back.searchParams.keys()].sort()).toEqual(["code", "state"]);
    expect(back.searchParams.get("state")).toBe("etat-123");
    const code = back.searchParams.get("code") as string;
    expect(code.length).toBeGreaterThanOrEqual(43);
    expect(res.headers.get("cache-control")).toBe("no-store");

    const grants = await sql`
      SELECT user_id, client_id, scope, revoked_at FROM oauth_grants`;
    expect(grants).toEqual([
      {
        user_id: w.userId,
        client_id: stats.clientId,
        scope: "orders:read",
        revoked_at: null,
      },
    ]);
    // Le code n'est gardé que par son empreinte, 60 secondes, pas encore utilisé.
    const codes = await sql`
      SELECT code_hash, used_at, extract(epoch FROM expires_at - created_at)::int AS ttl
      FROM oauth_codes`;
    expect(codes).toEqual([
      { code_hash: codeHash(code), used_at: null, ttl: 60 },
    ]);
    expect(codeHash(code)).not.toBe(code);
  });

  test("un compte livreur ou admin ne peut pas autoriser : 403, aucun accord", async () => {
    await accountWithPassword("courier", "livreur@example.test");
    await accountWithPassword("admin", "admin@example.test");
    for (const email of ["livreur@example.test", "admin@example.test"]) {
      const res = await consent({ email });
      expect(res.status).toBe(403);
      expect(res.headers.get("location")).toBeNull();
      expect(res.text).toContain("Seul un compte client peut autoriser");
    }
    expect(await count("oauth_grants")).toBe(0);
  });

  test("la page 403 réaffiche l'e-mail saisi, comme les pages 401 et 429, jamais le mot de passe", async () => {
    await accountWithPassword("courier", "livreur+tag@example.test");
    const res = await consent({ email: "livreur+tag@example.test" });
    expect(res.status).toBe(403);
    expect(res.text).toContain('value="livreur+tag@example.test"');
    expect(res.text).not.toContain(PASSWORD);
  });
});

describe("échanger le code contre un jeton (D41)", () => {
  test("le code s'échange contre un jeton délégué d'une heure, qui dit l'accord, le client et la portée", async () => {
    const code = await authorize();
    const res = await exchange({ code });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = json(res);
    expect(Object.keys(body).sort()).toEqual([
      "access_token",
      "expires_in",
      "scope",
      "token_type",
      "user_id",
    ]);
    expect(body).toMatchObject({
      token_type: "Bearer",
      expires_in: 3600,
      scope: "orders:read",
      user_id: w.userId,
    });

    const [grant] = await sql`SELECT id FROM oauth_grants`;
    const { header, payload } = decode(body.access_token);
    expect(header.alg).toBe("HS256");
    expect(Object.keys(payload).sort()).toEqual([
      "exp",
      "iat",
      "role",
      "scope",
      "sub",
      "userId",
    ]);
    expect(payload).toMatchObject({
      sub: grant.id,
      role: "delegate",
      scope: "orders:read",
      userId: w.userId,
    });
    expect((payload.exp as number) - (payload.iat as number)).toBe(
      DELEGATE_TTL_SECONDS,
    );
    expect(JSON.stringify(payload)).not.toContain(SECRETS.email);
    const [{ used }] =
      await sql`SELECT used_at IS NOT NULL AS used FROM oauth_codes`;
    expect(used).toBe(true);
  });

  test("un code déjà utilisé : 400 INVALID_GRANT, et l'accord est retiré", async () => {
    const code = await authorize();
    expect((await exchange({ code })).status).toBe(200);
    const again = await exchange({ code });
    expect(again.status).toBe(400);
    expect(isErrorShape(json(again))).toBe(true);
    expect(json(again).error.code).toBe("INVALID_GRANT");
    const [{ revoked }] =
      await sql`SELECT revoked_at IS NOT NULL AS revoked FROM oauth_grants`;
    expect(revoked).toBe(true);
  });

  test("deux échanges simultanés du même code : un seul jeton", async () => {
    const code = await authorize();
    const results = await Promise.all([exchange({ code }), exchange({ code })]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
  });

  test("un code de plus de 60 secondes : 400 INVALID_GRANT ; témoin : à 59 secondes, il passe", async () => {
    const age = async (code: string, seconds: number) => sql`
      UPDATE oauth_codes
      SET created_at = created_at - make_interval(secs => ${seconds}),
          expires_at = expires_at - make_interval(secs => ${seconds})
      WHERE code_hash = ${codeHash(code)}`;
    const old = await authorize();
    await age(old, 61);
    const refused = await exchange({ code: old });
    expect(refused.status).toBe(400);
    expect(json(refused).error.code).toBe("INVALID_GRANT");

    const recent = await authorize();
    await age(recent, 59);
    expect((await exchange({ code: recent })).status).toBe(200);
  });

  test("le code d'une autre application : 400 INVALID_GRANT, et il n'est pas consommé", async () => {
    const other = await registerClient(
      sql,
      "Autre App",
      "https://autre.example/cb",
    );
    const code = await authorize();
    const stolen = await exchange({
      code,
      client_id: other.clientId,
      client_secret: other.clientSecret,
      redirect_uri: "https://autre.example/cb",
    });
    expect(stolen.status).toBe(400);
    expect(json(stolen).error.code).toBe("INVALID_GRANT");
    // L'application à qui le code a été donné peut toujours l'échanger.
    expect((await exchange({ code })).status).toBe(200);
  });

  test("mauvais secret ou application inconnue : 400 INVALID_CLIENT, le code n'est pas consommé", async () => {
    const code = await authorize();
    const wrongSecret = await exchange({ code, client_secret: "pas-le-bon" });
    const unknownApp = await exchange({ code, client_id: UNKNOWN });
    for (const res of [wrongSecret, unknownApp]) {
      expect(res.status).toBe(400);
      expect(json(res).error.code).toBe("INVALID_CLIENT");
    }
    expect(json(wrongSecret)).toEqual(json(unknownApp));
    expect((await exchange({ code })).status).toBe(200);
  });

  describe("l'application s'authentifie par Authorization: Basic (RFC 6749, 2.3.1)", () => {
    /** Encodage d'un formulaire (RFC 6749, annexe B), avant le base64. */
    const formEncode = (value: string) =>
      new URLSearchParams({ v: value }).toString().slice(2);
    const basic = (id: string, secret: string) =>
      `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`;
    /** L'échange sans client_id ni client_secret dans le formulaire. */
    const exchangeWith = (
      authorization: string,
      change: Record<string, string> = {},
    ) => {
      const init = formBody({
        grant_type: "authorization_code",
        redirect_uri: REDIRECT,
        code: "",
        ...change,
      });
      const headers = new Headers(init.headers);
      headers.set("authorization", authorization);
      return send("/v1/oauth/token", { ...init, headers });
    };

    test("l'en-tête seul suffit : 200 et un jeton délégué", async () => {
      const code = await authorize();
      const res = await exchangeWith(
        basic(stats.clientId, stats.clientSecret),
        { code },
      );
      expect(res.status).toBe(200);
      expect(json(res).token_type).toBe("Bearer");
      expect(res.headers.get("cache-control")).toBe("no-store");
    });

    test("les valeurs sont décodées comme un formulaire : un secret avec « : », espace, % et accent", async () => {
      const secret = "s3:cr et+%é";
      await sql`UPDATE oauth_clients SET secret_hash = ${await hashPassword(secret)}
        WHERE id = ${stats.clientId}`;
      const code = await authorize();
      // Envoyé sans encodage : le « % » ne se décode pas, l'en-tête est illisible.
      const raw = await exchangeWith(basic(stats.clientId, secret), { code });
      expect(raw.status).toBe(400);
      expect(json(raw).error.code).toBe("INVALID_CLIENT");
      const res = await exchangeWith(
        basic(formEncode(stats.clientId), formEncode(secret)),
        { code },
      );
      expect(res.status).toBe(200);
    });

    test("mauvais secret par l'en-tête : la même réponse que par le formulaire", async () => {
      const code = await authorize();
      const viaHeader = await exchangeWith(
        basic(stats.clientId, "pas-le-bon"),
        { code },
      );
      const viaForm = await exchange({ code, client_secret: "pas-le-bon" });
      expect(viaHeader.status).toBe(400);
      expect(viaHeader.text).toBe(viaForm.text);
      expect((await exchange({ code })).status).toBe(200);
    });

    test("l'en-tête ET les champs du formulaire : 400 INVALID_CLIENT, même avec les bons secrets, le code n'est pas consommé", async () => {
      const code = await authorize();
      const res = await exchangeWith(
        basic(stats.clientId, stats.clientSecret),
        { code, client_id: stats.clientId, client_secret: stats.clientSecret },
      );
      expect(res.status).toBe(400);
      expect(json(res).error.code).toBe("INVALID_CLIENT");
      expect((await exchange({ code })).status).toBe(200);
    });

    test("un en-tête illisible : 400 INVALID_CLIENT, jamais 500, le code n'est pas consommé", async () => {
      const code = await authorize();
      const b64 = (text: string) => Buffer.from(text).toString("base64");
      for (const header of [
        "Basic",
        "Basic !!!!",
        `Basic ${b64("sans-deux-points")}`,
        `Basic ${b64("pas-un-uuid:secret")}`,
        `Basic ${b64(`${stats.clientId}:`)}`,
        `Basic ${b64(`${stats.clientId}:%zz`)}`,
        `Basic ${b64(`${stats.clientId}:${"x".repeat(129)}`)}`,
        `Basic ${Buffer.from([0xff, 0x3a, 0x61]).toString("base64")}`,
        `Bearer ${b64(`${stats.clientId}:${stats.clientSecret}`)}`,
      ]) {
        const res = await exchangeWith(header, { code });
        expect(res.status).toBe(400);
        expect(json(res).error.code).toBe("INVALID_CLIENT");
      }
      expect((await exchange({ code })).status).toBe(200);
    });

    test("ni en-tête ni champs, ou un seul des deux champs : 400 INVALID_CLIENT", async () => {
      const code = await authorize();
      const fields = (extra: Record<string, string>) =>
        send(
          "/v1/oauth/token",
          formBody({
            grant_type: "authorization_code",
            redirect_uri: REDIRECT,
            code,
            ...extra,
          }),
        );
      for (const res of [
        await fields({}),
        await fields({ client_id: stats.clientId }),
        await fields({ client_secret: stats.clientSecret }),
      ]) {
        expect(res.status).toBe(400);
        expect(json(res).error.code).toBe("INVALID_CLIENT");
      }
      expect((await exchange({ code })).status).toBe(200);
    });
  });

  test("une autre adresse de retour que celle de la demande : 400 INVALID_GRANT", async () => {
    const code = await authorize();
    const res = await exchange({ code, redirect_uri: `${REDIRECT}/autre` });
    expect(res.status).toBe(400);
    expect(json(res).error.code).toBe("INVALID_GRANT");
    expect((await exchange({ code })).status).toBe(200);
  });

  test("entrées piégées : jamais 500", async () => {
    // Un code qui n'a jamais existé.
    const unknown = await exchange({ code: "abc" });
    expect(json(unknown).error.code).toBe("INVALID_GRANT");
    // Un corps JSON au lieu d'un formulaire.
    const asJson = await send("/v1/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ grant_type: "authorization_code" }),
    });
    expect(asJson.status).toBe(400);
    expect(json(asJson).error.code).toBe("INVALID_FORM");
    // Un champ envoyé deux fois.
    const twice = await send("/v1/oauth/token", {
      ...formBody({}),
      body: "grant_type=authorization_code&code=a&code=b",
    });
    expect(twice.status).toBe(400);
    expect(json(twice).error.code).toBe("INVALID_FORM");
    // Un autre type d'échange, un champ inconnu, un caractère NUL.
    const otherGrant = await exchange({ code: "abc", grant_type: "password" });
    const extra = await exchange({ code: "abc", role: "admin" });
    const nul = await consent({ email: "lea\u0000@example.test" });
    for (const res of [otherGrant, extra, nul]) {
      expect(res.status).toBe(422);
      expect(json(res).error.code).toBe("VALIDATION_FAILED");
    }
    // Un paramètre manquant sur la page : 400 JSON, pas de page, pas de 500.
    const missing = await send(
      `/v1/oauth/authorize?client_id=${stats.clientId}`,
    );
    expect(missing.status).toBe(400);
    expect(json(missing).error.code).toBe("INVALID_PARAMETER");
  });
});

describe("le jeton délégué (D41)", () => {
  let bob: Awaited<ReturnType<typeof makeUser>>;
  let mine: string[];
  let bobOrder: string;

  beforeEach(async () => {
    bob = await makeUser("client", "Bob");
    mine = [
      (await createOrder(call, w)).body.id,
      (await createOrder(call, w)).body.id,
    ];
    bobOrder = (await createOrder(call, w, { token: bob.token })).body.id;
  });

  test("il lit les commandes de SON client, et seulement les siennes", async () => {
    const token = await delegateToken();
    const res = await call(`/v1/users/${w.userId}/orders`, { token });
    expect(res.status).toBe(200);
    expect(res.body.data.map((o: { id: string }) => o.id).sort()).toEqual(
      [...mine].sort(),
    );
    expect(res.text).not.toContain(bobOrder);
    // Même réponse avec l'id en majuscules (un UUID n'a pas de casse).
    const upper = await call(`/v1/users/${w.userId.toUpperCase()}/orders`, {
      token,
    });
    expect(upper.status).toBe(200);
    expect(upper.body.data).toHaveLength(2);

    // Les commandes de Bob : introuvables, comme un compte qui n'existe pas.
    const other = await call(`/v1/users/${bob.id}/orders`, { token });
    const nobody = await call(`/v1/users/${UNKNOWN}/orders`, { token });
    expect(other.status).toBe(404);
    expect(other.body.error.code).toBe("USER_NOT_FOUND");
    expect(other.text).toBe(nobody.text);
    expect(other.text).not.toContain(bobOrder);
  });

  test("créer, payer, ou toute autre route : 403, rien d'écrit", async () => {
    const token = await delegateToken();
    const created = await createOrder(call, w, { token });
    const paid = await call(`/v1/orders/${mine[0]}/payments`, {
      token,
      json: { method: "card" },
      headers: { "idempotency-key": "cle-deleguee-01" },
    });
    const others = await Promise.all([
      call("/v1/orders", { token }),
      call(`/v1/orders/${mine[0]}`, { token }),
      call(`/v1/orders/${mine[0]}`, {
        method: "PATCH",
        token,
        json: { status: "delivered" },
      }),
      call("/v1/admin/orders", { token }),
      call("/v1/restaurants?q=test", { token }),
      call(`/v1/restaurants/${w.restaurantId}/orders`, { token }),
      call(`/v1/users/${w.userId}`, { token }),
      call(`/v1/users/${w.userId}`, {
        method: "PATCH",
        token,
        json: { firstName: "Pirate" },
      }),
      // Ni lister ni retirer les accords : c'est le client qui le fait (D42).
      call(`/v1/users/${w.userId}/grants`, { token }),
      call(`/v1/users/${w.userId}/grants/${decode(token).payload.sub}`, {
        method: "DELETE",
        token,
      }),
    ]);
    for (const res of [created, paid, ...others]) {
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("FORBIDDEN");
      expect(res.text).not.toContain(mine[0] as string);
    }
    expect(await count("orders")).toBe(3);
    expect(await count("payments")).toBe(0);
    const [{ first_name }] =
      await sql`SELECT first_name FROM users WHERE id = ${w.userId}`;
    expect(first_name).toBe("Léa");
  });

  test("un compte ou un partenaire sur la route déléguée : 403", async () => {
    const courier = await makeUser("courier");
    const admin = await makeUser("admin");
    const partner = await issuePartner(
      sql,
      "Stats Resto",
      w.restaurantId,
      TEST_AUTH.secret,
    );
    for (const token of [
      undefined, // le jeton de compte de Léa elle-même
      courier.token,
      admin.token,
      partner?.token,
    ]) {
      const res = await call(`/v1/users/${w.userId}/orders`, { token });
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("FORBIDDEN");
    }
  });

  test("jeton délégué falsifié ou incomplet : 401 ; témoin : le même contenu bien signé passe", async () => {
    const token = await delegateToken();
    const content = decode(token).payload;
    // Le client réécrit sans re-signer : la signature ne correspond plus.
    const [h, p, s] = token.split(".");
    const forgedPayload = Buffer.from(
      JSON.stringify({
        ...JSON.parse(Buffer.from(p as string, "base64url").toString()),
        userId: bob.id,
      }),
    ).toString("base64url");
    const forged = `${h}.${forgedPayload}.${s}`;
    const { userId: _u, ...noUser } = content;
    const { scope: _s, ...noScope } = content;
    const cases = [
      forged,
      await signed({ ...noUser }),
      await signed({ ...noScope }),
      // Un jeton de compte qui porterait un client délégué : mal formé.
      await signed({ sub: w.userId, role: "client", userId: bob.id }),
    ];
    for (const bad of cases) {
      const res = await call(`/v1/users/${w.userId}/orders`, { token: bad });
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe("UNAUTHENTICATED");
    }
    const witness = await signed({
      sub: content.sub,
      role: "delegate",
      scope: "orders:read",
      userId: w.userId,
    });
    const ok = await call(`/v1/users/${w.userId}/orders`, { token: witness });
    expect(ok.status).toBe(200);
  });
});

describe("garde-fou des réponses : pages HTML et redirections (D41)", () => {
  test("statut et type de média contrôlés pour toute réponse", () => {
    expect(checkResponseMediaType("showConsentPage", 200, "text/html")).toBe(
      null,
    );
    expect(checkResponseMediaType("submitConsent", 302, null)).toBe(null);
    expect(checkResponseMediaType("revokeGrant", 204, null)).toBe(null);
    expect(
      checkResponseMediaType(
        "exchangeAuthorizationCode",
        400,
        "application/json",
      ),
    ).toBe(null);
    // Une page là où le contrat attend du JSON, et l'inverse.
    expect(checkResponseMediaType("listOrders", 200, "text/html")).not.toBe(
      null,
    );
    expect(
      checkResponseMediaType("showConsentPage", 200, "application/json"),
    ).not.toBe(null);
    // Un statut non déclaré (une redirection sur la page), une page vide.
    expect(checkResponseMediaType("showConsentPage", 302, null)).not.toBe(null);
    expect(checkResponseMediaType("showConsentPage", 200, null)).not.toBe(null);
  });

  test("une page servie avec un statut ou un type non déclaré devient une 500 ; témoin : la bonne page passe", async () => {
    const guarded = new Hono<Env>();
    guarded.use(contractGuard);
    guarded.get("/:kind", (c) => {
      c.set("operationId", "showConsentPage");
      const kind = c.req.param("kind");
      if (kind === "redirect") return c.redirect("https://evil.example", 302);
      if (kind === "json") return c.json({ ok: true }, 200);
      return c.html("<p>page</p>", 200);
    });
    for (const kind of ["redirect", "json"]) {
      const res = await guarded.request(`/${kind}`);
      expect(res.status).toBe(500);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe("CONTRACT_VIOLATION");
    }
    const page = await guarded.request("/page");
    expect(page.status).toBe(200);
    expect(await page.text()).toBe("<p>page</p>");
  });
});

describe("enregistrer une application (D41)", () => {
  test("adresse de retour : https, ou http sur la machine seulement ; ni fragment, ni identifiants", () => {
    for (const ok of [
      REDIRECT,
      "https://stats.example/retour?app=1",
      "http://localhost:9/retour",
      "http://127.0.0.1:8080/cb",
    ]) {
      expect(redirectUriProblem(ok)).toBeNull();
    }
    for (const bad of [
      "javascript:alert(1)",
      "http://stats.example/retour",
      "https://stats.example/retour#jeton",
      "https://moi:secret@stats.example/retour",
      "/retour",
      "https://stats.example/re tour",
    ]) {
      expect(redirectUriProblem(bad)).not.toBeNull();
    }
  });

  test("le secret n'est gardé que haché (Argon2id), et la base refuse une adresse non web", async () => {
    const [row] = await sql`
      SELECT secret_hash FROM oauth_clients WHERE id = ${stats.clientId}`;
    expect(row.secret_hash).toStartWith("$argon2id$");
    expect(row.secret_hash).not.toContain(stats.clientSecret);
    const insert = async (uri: string) =>
      sql`INSERT INTO oauth_clients (name, redirect_uri, secret_hash) VALUES ('X', ${uri}, 'h')`;
    await expect(insert("javascript:alert(1)")).rejects.toThrow(
      "oauth_clients_redirect_uri_web",
    );
    await expect(insert(`${REDIRECT}#x`)).rejects.toThrow(
      "oauth_clients_redirect_uri_web",
    );
  });
});

describe("retirer son accord (D42)", () => {
  const OTHER_REDIRECT = "https://autre.example/cb";
  let other: { clientId: string; clientSecret: string };
  let bob: Awaited<ReturnType<typeof makeUser>>;

  beforeEach(async () => {
    other = await registerClient(sql, "Autre App", OTHER_REDIRECT);
    bob = await makeUser("client", "Bob");
  });

  /** Le parcours complet avec la seconde application. */
  async function otherToken() {
    const code = await authorize({
      client_id: other.clientId,
      redirect_uri: OTHER_REDIRECT,
    });
    const res = await exchange({
      code,
      client_id: other.clientId,
      client_secret: other.clientSecret,
      redirect_uri: OTHER_REDIRECT,
    });
    return json(res).access_token as string;
  }
  const readOrders = (token: string) =>
    call(`/v1/users/${w.userId}/orders`, { token });
  const grantOf = (token: string) => decode(token).payload.sub as string;

  test("la liste : ses accords actifs (application, portée, date), ni ceux d'un autre, ni ceux qu'il a retirés", async () => {
    // Retiré d'abord : l'autorisation suivante ouvre alors un accord neuf.
    const gone = await grantWithCode(sql, w.userId, stats.clientId);
    await sql`UPDATE oauth_grants SET revoked_at = now() WHERE id = ${gone.grantId}`;
    const first = await delegateToken();
    await otherToken();
    const bobs = await grantWithCode(sql, bob.id, stats.clientId);

    const res = await call(`/v1/users/${w.userId}/grants`);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(2);
    for (const grant of res.body.data) {
      expect(Object.keys(grant).sort()).toEqual([
        "appName",
        "createdAt",
        "id",
        "scope",
      ]);
      expect(grant.scope).toBe("orders:read");
    }
    // Du plus récent au plus ancien.
    expect(res.body.data.map((g: { appName: string }) => g.appName)).toEqual([
      "Autre App",
      "Stats Repas",
    ]);
    expect(res.body.data[1].id).toBe(grantOf(first));
    expect(res.text).not.toContain(bobs.grantId);
    expect(res.text).not.toContain(gone.grantId);
  });

  test("autoriser deux fois la même application : un seul accord listé, et le retirer coupe les deux jetons", async () => {
    const before = await delegateToken();
    const after = await delegateToken();
    expect(grantOf(after)).toBe(grantOf(before));
    expect(await count("oauth_grants")).toBe(1);
    expect(await count("oauth_codes")).toBe(2);

    const list = await call(`/v1/users/${w.userId}/grants`);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0].id).toBe(grantOf(before));

    const res = await call(`/v1/users/${w.userId}/grants/${grantOf(before)}`, {
      method: "DELETE",
    });
    expect(res.status).toBe(204);
    for (const token of [before, after]) {
      const refused = await readOrders(token);
      expect(refused.status).toBe(401);
      expect(refused.body.error.code).toBe("TOKEN_REVOKED");
    }
    // Une fois retiré, l'autorisation suivante ouvre un accord neuf.
    const again = await delegateToken();
    expect(grantOf(again)).not.toBe(grantOf(before));
    expect((await readOrders(again)).status).toBe(200);
  });

  test("les accords d'un autre : 404, comme un compte inexistant", async () => {
    await grantWithCode(sql, bob.id, stats.clientId);
    const res = await call(`/v1/users/${bob.id}/grants`);
    const nobody = await call(`/v1/users/${UNKNOWN}/grants`);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("USER_NOT_FOUND");
    expect(res.text).toBe(nobody.text);
  });

  test("retirer : 204, puis le jeton de cette application est refusé (401 TOKEN_REVOKED) ; l'autre accord du client continue", async () => {
    const statsToken = await delegateToken();
    const otherAppToken = await otherToken();
    expect((await readOrders(statsToken)).status).toBe(200);
    expect((await readOrders(otherAppToken)).status).toBe(200);

    const res = await call(
      `/v1/users/${w.userId}/grants/${grantOf(statsToken)}`,
      { method: "DELETE" },
    );
    expect(res.status).toBe(204);
    expect(res.text).toBe("");

    const refused = await readOrders(statsToken);
    expect(refused.status).toBe(401);
    expect(isErrorShape(refused.body)).toBe(true);
    expect(refused.body.error.code).toBe("TOKEN_REVOKED");
    expect(refused.body.data).toBeUndefined();
    // Les autres ne sont pas touchés : l'autre application, le compte du client.
    expect((await readOrders(otherAppToken)).status).toBe(200);
    expect((await call("/v1/orders")).status).toBe(200);
    const rows = await sql`
      SELECT c.name, g.revoked_at IS NOT NULL AS revoked
      FROM oauth_grants g JOIN oauth_clients c ON c.id = g.client_id
      ORDER BY c.name`;
    expect(rows).toEqual([
      { name: "Autre App", revoked: false },
      { name: "Stats Repas", revoked: true },
    ]);
    const list = await call(`/v1/users/${w.userId}/grants`);
    expect(list.body.data.map((g: { appName: string }) => g.appName)).toEqual([
      "Autre App",
    ]);
  });

  test("retirer l'accord d'un autre client : 404, rien ne change", async () => {
    const bobs = await grantWithCode(sql, bob.id, stats.clientId);
    const viaMine = await call(`/v1/users/${w.userId}/grants/${bobs.grantId}`, {
      method: "DELETE",
    });
    const unknown = await call(`/v1/users/${w.userId}/grants/${UNKNOWN}`, {
      method: "DELETE",
    });
    expect(viaMine.status).toBe(404);
    expect(viaMine.body.error.code).toBe("GRANT_NOT_FOUND");
    expect(viaMine.text).toBe(unknown.text);
    const viaHis = await call(`/v1/users/${bob.id}/grants/${bobs.grantId}`, {
      method: "DELETE",
    });
    expect(viaHis.status).toBe(404);
    expect(viaHis.body.error.code).toBe("USER_NOT_FOUND");
    const [{ revoked_at }] =
      await sql`SELECT revoked_at FROM oauth_grants WHERE id = ${bobs.grantId}`;
    expect(revoked_at).toBeNull();
  });

  test("retirer deux fois : 204, la date du premier retrait est gardée", async () => {
    const { grantId } = await grantWithCode(sql, w.userId, stats.clientId);
    const path = `/v1/users/${w.userId}/grants/${grantId}`;
    expect((await call(path, { method: "DELETE" })).status).toBe(204);
    const [{ revoked_at: first }] =
      await sql`SELECT revoked_at FROM oauth_grants WHERE id = ${grantId}`;
    expect((await call(path, { method: "DELETE" })).status).toBe(204);
    const [{ revoked_at: second }] =
      await sql`SELECT revoked_at FROM oauth_grants WHERE id = ${grantId}`;
    expect(first).not.toBeNull();
    expect(second).toEqual(first);
  });

  test("un livreur ou un admin ne gère pas d'accords : 403", async () => {
    for (const role of ["courier", "admin"] as const) {
      const account = await makeUser(role);
      const res = await call(`/v1/users/${account.id}/grants`, {
        token: account.token,
      });
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("FORBIDDEN");
    }
  });

  test("révoqué : 401 sur toute route, avant même le refus du rôle (403)", async () => {
    const token = await delegateToken();
    await call(`/v1/users/${w.userId}/grants/${grantOf(token)}`, {
      method: "DELETE",
    });
    const res = await createOrder(call, w, { token });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("TOKEN_REVOKED");
    expect(await count("orders")).toBe(0);
  });

  test("un code rejoué retire l'accord : le jeton déjà émis avec lui est refusé", async () => {
    const code = await authorize();
    const token = json(await exchange({ code })).access_token as string;
    expect((await readOrders(token)).status).toBe(200);
    expect((await exchange({ code })).status).toBe(400);
    const res = await readOrders(token);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("TOKEN_REVOKED");
  });

  test("un jeton bien signé pour un accord inconnu, ou pour l'accord d'un autre client : 401 TOKEN_REVOKED", async () => {
    const bobs = await grantWithCode(sql, bob.id, stats.clientId);
    for (const sub of [UNKNOWN, bobs.grantId]) {
      const token = await signed({
        sub,
        role: "delegate",
        scope: "orders:read",
        userId: w.userId,
      });
      const res = await readOrders(token);
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe("TOKEN_REVOKED");
    }
  });

  test("un compte ne paie aucune lecture de plus : oauth_grants n'est relue que pour un jeton délégué", async () => {
    // Espion qui garde le texte de chaque requête SQL envoyée par l'application.
    const queries: string[] = [];
    const spy = new Proxy(sql, {
      apply(target, thisArg, args) {
        if (Array.isArray(args[0])) queries.push(args[0].join("?"));
        return Reflect.apply(target, thisArg, args);
      },
    });
    const spied = client(makeApp({}, spy));
    const readsGrants = () =>
      queries.filter((q) =>
        /FROM oauth_grants g JOIN oauth_clients c[\s\S]*WHERE g\.id =/.test(q),
      ).length;

    expect((await spied(`/v1/users/${w.userId}`)).status).toBe(200);
    expect(queries.length).toBeGreaterThan(0);
    expect(readsGrants()).toBe(0);
    // Témoin : avec un jeton délégué, l'accord est relu une fois par requête.
    const token = await delegateToken();
    await spied(`/v1/users/${w.userId}/orders`, { token });
    await spied(`/v1/users/${w.userId}/orders`, { token });
    expect(readsGrants()).toBe(2);
  });

  describe("désactiver une application (revue de la PR #27)", () => {
    test("ses jetons sont refusés dès la requête suivante (401 TOKEN_REVOKED), ceux de l'autre application non, et elle sort de la liste", async () => {
      const statsToken = await delegateToken();
      const otherAppToken = await otherToken();
      expect((await readOrders(statsToken)).status).toBe(200);

      expect(await revokeClient(sql, stats.clientId)).toBe("revoked");
      const refused = await readOrders(statsToken);
      expect(refused.status).toBe(401);
      expect(refused.body.error.code).toBe("TOKEN_REVOKED");
      expect((await readOrders(otherAppToken)).status).toBe(200);
      const list = await call(`/v1/users/${w.userId}/grants`);
      expect(list.body.data.map((g: { appName: string }) => g.appName)).toEqual(
        ["Autre App"],
      );
      // Les accords des clients ne sont pas modifiés : seule l'application l'est.
      expect(
        await sql`SELECT revoked_at FROM oauth_grants WHERE id = ${grantOf(statsToken)}`,
      ).toEqual([{ revoked_at: null }]);
    });

    test("sa page : erreur 400 sans redirection, ni à l'affichage ni à l'envoi, aucun accord créé", async () => {
      await revokeClient(sql, stats.clientId);
      const page = await send(pageUrl());
      const submit = await consent();
      for (const res of [page, submit]) {
        expect(res.status).toBe(400);
        expect(res.headers.get("location")).toBeNull();
        expect(res.headers.get("content-type")).toStartWith("text/html");
        expect(res.text).not.toContain("Stats Repas");
      }
      expect(await count("oauth_grants")).toBe(0);
    });

    test("son échange de code : 400 INVALID_CLIENT, par le formulaire comme par l'en-tête Basic, même avec un code encore valable", async () => {
      const code = await authorize();
      await revokeClient(sql, stats.clientId);
      const viaForm = await exchange({ code });
      const basic = `Basic ${Buffer.from(`${stats.clientId}:${stats.clientSecret}`).toString("base64")}`;
      const init = formBody({
        grant_type: "authorization_code",
        redirect_uri: REDIRECT,
        code,
      });
      const headers = new Headers(init.headers);
      headers.set("authorization", basic);
      const viaHeader = await send("/v1/oauth/token", { ...init, headers });
      for (const res of [viaForm, viaHeader]) {
        expect(res.status).toBe(400);
        expect(json(res).error.code).toBe("INVALID_CLIENT");
      }
      // Même réponse qu'une application inconnue : rien n'indique laquelle.
      expect(viaForm.text).toBe(
        (await exchange({ code, client_id: UNKNOWN })).text,
      );
    });

    test("deux fois : « déjà désactivée », la date de la première est gardée ; inconnue : « unknown »", async () => {
      expect(await revokeClient(sql, stats.clientId)).toBe("revoked");
      const [{ revoked_at: first }] =
        await sql`SELECT revoked_at FROM oauth_clients WHERE id = ${stats.clientId}`;
      expect(await revokeClient(sql, stats.clientId)).toBe("already_revoked");
      const [{ revoked_at: second }] =
        await sql`SELECT revoked_at FROM oauth_clients WHERE id = ${stats.clientId}`;
      expect(first).not.toBeNull();
      expect(second).toEqual(first);
      expect(await revokeClient(sql, UNKNOWN)).toBe("unknown");
      const before = async () =>
        sql`UPDATE oauth_clients SET revoked_at = created_at - interval '1 second' WHERE id = ${other.clientId}`;
      await expect(before()).rejects.toThrow(
        "oauth_clients_revoked_after_created",
      );
    });

    test("le script oauth:revoke : 2 si l'usage est faux, 1 si l'application est inconnue, 0 sinon", () => {
      const run = (...args: string[]) => {
        const proc = Bun.spawnSync(
          [process.execPath, "scripts/oauth-revoke.ts", ...args],
          {
            cwd: join(import.meta.dir, ".."),
            env: {
              PATH: process.env.PATH ?? "",
              DATABASE_URL: process.env.TEST_DATABASE_URL ?? "",
            },
          },
        );
        return {
          exitCode: proc.exitCode,
          stdout: proc.stdout.toString(),
          stderr: proc.stderr.toString(),
        };
      };
      for (const bad of [[], ["pas-un-uuid"]]) {
        const res = run(...bad);
        expect(res.exitCode).toBe(2);
        expect(res.stderr).toContain("usage : bun run oauth:revoke");
      }
      const unknown = run(UNKNOWN);
      expect(unknown.exitCode).toBe(1);
      expect(unknown.stderr).toContain("Aucune application");
      const ok = run(stats.clientId);
      expect(ok.exitCode).toBe(0);
      expect(ok.stdout).toContain("désactivée");
      const again = run(stats.clientId);
      expect(again.exitCode).toBe(0);
      expect(again.stdout).toContain("déjà désactivée");
    });
  });
});
