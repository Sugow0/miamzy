import { beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { decode, sign } from "hono/jwt";
import { DELEGATE_TTL_SECONDS } from "../src/auth";
import { checkResponseMediaType } from "../src/contract";
import { contractGuard, type Env } from "../src/http";
import { codeHash, redirectUriProblem, registerClient } from "../src/oauth";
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
