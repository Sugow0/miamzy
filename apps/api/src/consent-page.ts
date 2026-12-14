// Pages de l'écran d'autorisation (bloc 2, étape 12, D41). HTML statique, sans
// script. `html` de hono échappe TOUT texte inséré (`<`, `>`, `&`, `"`, `'`) : le
// nom de l'application, choisi par celui qui l'enregistre, l'e-mail saisi et le
// `state` envoyé par l'application ne peuvent pas devenir du code dans la page.

import { createHash } from "node:crypto";
import type { Context } from "hono";
import { html, raw } from "hono/html";

// La seule feuille de style, dans la page. La politique de sécurité (CSP)
// n'autorise que CE texte, par son empreinte : un style injecté ne s'applique pas.
const STYLE = [
  "body{font-family:system-ui,sans-serif;background:#f6f5f2;color:#1d1d1f;margin:0}",
  "main{max-width:26rem;margin:3rem auto;background:#fff;border-radius:12px;padding:2rem;box-shadow:0 2px 12px rgba(0,0,0,.08)}",
  ".brand{font-weight:700;color:#c2410c;margin:0 0 1rem}",
  "h1{font-size:1.35rem;line-height:1.3;margin:0 0 1rem}",
  "p{line-height:1.5}",
  "ul{padding-left:1.2rem;line-height:1.5}",
  "label{display:block;margin:.8rem 0 .3rem;font-weight:600}",
  "input{width:100%;box-sizing:border-box;padding:.6rem;border:1px solid #bbb;border-radius:6px;font:inherit}",
  ".actions{display:flex;flex-direction:row-reverse;gap:.8rem;margin-top:1.5rem}",
  "button{flex:1;padding:.7rem;border-radius:6px;font:inherit;font-weight:600;cursor:pointer}",
  ".allow{background:#c2410c;color:#fff;border:0}",
  ".deny{background:#fff;color:#1d1d1f;border:1px solid #bbb}",
  ".error{background:#fde8e8;color:#9b1c1c;padding:.7rem;border-radius:6px}",
  ".note{font-size:.85rem;color:#555}",
].join("");
const STYLE_HASH = createHash("sha256").update(STYLE).digest("base64");

/**
 * En-têtes de toute réponse des pages d'autorisation, redirections comprises.
 * - CSP : rien d'autre que la feuille de style ci-dessus (aucun script, aucune
 *   image, aucune ressource externe) ; le formulaire ne peut être envoyé qu'à
 *   l'API, et la redirection qui suit qu'à l'application (`returnTo`, l'origine
 *   de son adresse de retour enregistrée) ; la page ne s'affiche dans aucun cadre.
 * - `X-Frame-Options: DENY` : la même interdiction pour les navigateurs anciens
 *   (anti-clickjacking : un site piégé ne peut pas superposer un faux bouton
 *   au-dessus de « Autoriser »).
 * - `Cache-Control: no-store` : ni la page (e-mail saisi), ni la redirection (code)
 *   ne restent dans un cache.
 */
export function setPageHeaders(c: Context, returnTo?: string) {
  c.header(
    "Content-Security-Policy",
    [
      "default-src 'none'",
      `style-src 'sha256-${STYLE_HASH}'`,
      `form-action ${returnTo ? `'self' ${returnTo}` : "'none'"}`,
      "frame-ancestors 'none'",
      "base-uri 'none'",
    ].join("; "),
  );
  c.header("X-Frame-Options", "DENY");
  c.header("Cache-Control", "no-store");
  c.header("Referrer-Policy", "no-referrer");
  c.header("X-Content-Type-Options", "nosniff");
}

const layout = (
  title: string,
  body: ReturnType<typeof html>,
) => html`<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>${raw(STYLE)}</style>
</head>
<body><main>
<p class="brand">Miamzy</p>
${body}
</main></body>
</html>`;

/** La demande d'une application, telle que la page la reprend dans ses champs cachés. */
export type ConsentRequest = {
  clientId: string;
  appName: string;
  redirectUri: string;
  state: string;
  scope: string;
};

/**
 * « <Application> souhaite lire vos commandes » : e-mail, mot de passe, Refuser,
 * Autoriser. `message` : un refus à expliquer (mauvais identifiants, blocage, rôle).
 * Autoriser est le premier bouton du formulaire (la touche Entrée l'actionne) ;
 * la feuille de style l'affiche à droite. Refuser n'exige pas les champs.
 */
export function consentPage(
  request: ConsentRequest,
  options: { message?: string; email?: string } = {},
) {
  return layout(
    `${request.appName} souhaite lire vos commandes`,
    html`<h1><strong>${request.appName}</strong> souhaite lire vos commandes</h1>
<p>Si vous l'autorisez, cette application pourra :</p>
<ul><li>lire vos commandes : plats, montants, dates et statut.</li></ul>
<p>Elle ne pourra ni commander, ni payer, ni voir votre e-mail ou votre téléphone.
Vous pourrez retirer cet accès à tout moment.</p>
${options.message ? html`<p class="error" role="alert">${options.message}</p>` : ""}
<form method="post" action="/v1/oauth/authorize">
<input type="hidden" name="client_id" value="${request.clientId}">
<input type="hidden" name="redirect_uri" value="${request.redirectUri}">
<input type="hidden" name="state" value="${request.state}">
<input type="hidden" name="scope" value="${request.scope}">
<label for="email">E-mail de votre compte Miamzy</label>
<input id="email" type="email" name="email" value="${options.email ?? ""}" autocomplete="username" maxlength="254" required>
<label for="password">Mot de passe</label>
<input id="password" type="password" name="password" autocomplete="current-password" maxlength="128" required>
<div class="actions">
<button class="allow" type="submit" name="decision" value="allow">Autoriser</button>
<button class="deny" type="submit" name="decision" value="deny" formnovalidate>Refuser</button>
</div>
</form>
<p class="note">Vous serez ensuite renvoyé vers l'application.</p>`,
  );
}

/**
 * Demande invalide (application inconnue, adresse de retour non enregistrée) :
 * on le dit au client, et on ne le renvoie NULLE PART (pas de lien, pas de
 * redirection) : l'adresse fournie n'est pas une adresse de confiance.
 */
export function invalidRequestPage() {
  return layout(
    "Demande d'autorisation invalide",
    html`<h1>Demande d'autorisation invalide</h1>
<p>Cette application est inconnue de Miamzy, ou l'adresse de retour demandée n'est
pas celle qu'elle a enregistrée. Aucun accès n'a été donné et vous n'avez pas été
redirigé.</p>
<p class="note">Fermez cette page et signalez le problème à l'application.</p>`,
  );
}
