// Le contrat (contracts/openapi.yaml) est la source de vérité : les validateurs
// de paramètres, de corps et de réponses sont construits depuis lui au démarrage.
// Aucun schéma n'est recopié dans le code.

import type { ErrorObject, ValidateFunction } from "ajv";
import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { parse } from "yaml";
import { ROLES, SCOPES } from "./auth";
import { ApiError, type ErrorDetail } from "./errors";
import { issueFor } from "./messages";

type JsonSchema = Record<string, unknown>;

/**
 * `x-roles` doit être une liste de rôles connus. Une faute de frappe (`admn`) ou
 * une valeur seule au lieu d'une liste changerait en silence qui a accès à la
 * route : l'API refuse de démarrer, comme pour une liste absente (D25).
 */
export function checkRoles(operationId: string, value: unknown): string[] {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    !value.every((r) => (ROLES as readonly unknown[]).includes(r))
  ) {
    throw new Error(
      `${operationId} : x-roles doit être une liste parmi ${ROLES.join(", ")} (reçu : ${JSON.stringify(value)}).`,
    );
  }
  return value;
}

/**
 * `x-scopes` (2.5.0, D38) : absent, ou une liste NON VIDE de portées connues. Une
 * faute de frappe (`order:read`) fermerait la route au partenaire ; une liste vide
 * ne voudrait rien dire. Dans les deux cas l'API refuse de démarrer, comme pour
 * `x-roles`.
 */
export function checkScopes(operationId: string, value: unknown): string[] {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    !value.every((s) => (SCOPES as readonly unknown[]).includes(s))
  ) {
    throw new Error(
      `${operationId} : x-scopes doit être une liste non vide parmi ${SCOPES.join(", ")} (reçu : ${JSON.stringify(value)}).`,
    );
  }
  return value;
}
type Ref = { $ref: string };
type Parameter = {
  name: string;
  in: "path" | "query" | "header";
  required?: boolean;
  schema: JsonSchema;
};
/** Corps décrits par type de média : `application/json`, `text/html` (2.6.0)… */
type Content = Record<string, { schema?: JsonSchema }>;
type ResponseObject = { content?: Content };
type Operation = {
  operationId: string;
  security?: unknown[];
  "x-roles"?: string[];
  "x-scopes"?: string[];
  parameters?: (Parameter | Ref)[];
  requestBody?: { content: Content };
  responses: Record<string, ResponseObject | Ref>;
};
type Spec = {
  paths: Record<string, Record<string, Operation>>;
  components: {
    schemas: Record<string, JsonSchema>;
    parameters: Record<string, Parameter>;
    responses: Record<string, ResponseObject>;
  };
};

const specUrl = new URL("../../../contracts/openapi.yaml", import.meta.url);
const spec = parse(await Bun.file(specUrl).text()) as Spec;

function deref<T extends object>(
  value: T | Ref,
  section: "parameters" | "responses",
): T {
  if (!("$ref" in value)) return value;
  const name = value.$ref.split("/").pop() as string;
  return spec.components[section][name] as unknown as T;
}

/** `#/components/...` devient une référence absolue vers le contrat chargé dans Ajv. */
function absolute(schema: JsonSchema): JsonSchema {
  const ref = schema.$ref;
  return typeof ref === "string" && ref.startsWith("#")
    ? { $ref: `contract${ref}` }
    : schema;
}

function makeAjv(options: { coerce: boolean }) {
  const ajv = new Ajv2020({
    allErrors: true,
    strict: true,
    strictTypes: false,
    coerceTypes: options.coerce,
    useDefaults: options.coerce,
  });
  addFormats(ajv);
  ajv.addKeyword("components");
  ajv.addSchema({
    $id: "contract",
    components: { schemas: spec.components.schemas },
  });
  return ajv;
}

// Paramètres : coercition (une query string est toujours du texte) + valeurs par défaut.
const paramsAjv = makeAjv({ coerce: true });
// Corps et réponses : aucune coercition, le type doit être exact.
const strictAjv = makeAjv({ coerce: false });

type OperationInfo = {
  isPublic: boolean;
  roles: string[];
  scopes: string[];
  paramValidator: ValidateFunction;
  aliases: Map<string, string>;
  paramSpecs: Parameter[];
  bodyValidator?: ValidateFunction;
  /** Par statut : les types de média déclarés, et le schéma du corps JSON s'il y en a un. */
  responses: Map<number, { mediaTypes: string[]; schema?: JsonSchema }>;
};

const key = (p: Parameter) =>
  p.in === "header" ? p.name.toLowerCase() : p.name;

const operations = new Map<string, OperationInfo>();
for (const methods of Object.values(spec.paths)) {
  for (const op of Object.values(methods)) {
    const paramSpecs = (op.parameters ?? []).map((p) =>
      deref<Parameter>(p, "parameters"),
    );
    const aliases = new Map(paramSpecs.map((p) => [key(p), p.name]));
    // Un corps JSON, ou un formulaire (2.6.0 : page d'autorisation, échange de
    // code OAuth). Les deux se valident avec le même schéma : un formulaire lu
    // par readForm() est un objet de chaînes.
    const body = op.requestBody?.content;
    const bodySchema = (
      body?.["application/json"] ?? body?.["application/x-www-form-urlencoded"]
    )?.schema;
    const responses = new Map<
      number,
      { mediaTypes: string[]; schema?: JsonSchema }
    >();
    for (const [status, response] of Object.entries(op.responses)) {
      const content =
        deref<ResponseObject>(response, "responses").content ?? {};
      const schema = content["application/json"]?.schema;
      responses.set(Number(status), {
        mediaTypes: Object.keys(content),
        ...(schema && { schema: absolute(schema) }),
      });
    }
    operations.set(op.operationId, {
      // Le contrat est privé par défaut (`security` global) : une opération n'est
      // publique que si elle déclare explicitement `security: []`.
      isPublic: Array.isArray(op.security) && op.security.length === 0,
      // Rôles autorisés (2.1.0). Absent = aucun : voir operation() dans http.ts.
      roles: checkRoles(op.operationId, op["x-roles"]),
      // Portées acceptées (2.5.0). Absent = aucune : un jeton limité n'y entre pas.
      scopes: checkScopes(op.operationId, op["x-scopes"]),
      paramSpecs,
      aliases,
      paramValidator: paramsAjv.compile({
        type: "object",
        // Un paramètre peut reprendre un schéma partagé (2.6.0 : `RedirectUri`).
        properties: Object.fromEntries(
          paramSpecs.map((p) => [key(p), absolute(p.schema)]),
        ),
        required: paramSpecs.filter((p) => p.required).map(key),
      }),
      bodyValidator: bodySchema
        ? strictAjv.compile(absolute(bodySchema))
        : undefined,
      responses,
    });
  }
}

const responseValidators = new Map<JsonSchema, ValidateFunction>();

function operationInfo(operationId: string): OperationInfo {
  const info = operations.get(operationId);
  if (!info) throw new Error(`operationId inconnu du contrat : ${operationId}`);
  return info;
}

/** Rôles autorisés par le contrat pour une opération privée (`x-roles`). */
export const allowedRoles = (operationId: string) =>
  operationInfo(operationId).roles;

/** Portées acceptées par le contrat pour une opération (`x-scopes`, D38). */
export const allowedScopes = (operationId: string) =>
  operationInfo(operationId).scopes;

/** Vrai si le contrat déclare l'opération publique (`security: []`). */
export const isPublicOperation = (operationId: string) =>
  operationInfo(operationId).isPublic;

function toDetails(
  errors: ErrorObject[],
  aliases: Map<string, string> = new Map(),
): ErrorDetail[] {
  return errors.map((e) => {
    const path = e.instancePath.split("/").filter(Boolean);
    if (e.keyword === "required") path.push(e.params.missingProperty);
    if (e.keyword === "additionalProperties")
      path.push(e.params.additionalProperty);
    const field = path.map((p) => aliases.get(p) ?? p).join(".");
    return { field: field || "(corps)", issue: issueFor(e) };
  });
}

type RawParams = {
  path: Record<string, string>;
  query: Record<string, string>;
  header: (name: string) => string | undefined;
};

/** Valide et convertit chemin, query et en-têtes d'après le contrat. 400 si invalide. */
export function validateParameters(
  operationId: string,
  raw: RawParams,
): Record<string, unknown> {
  const info = operationInfo(operationId);
  const values: Record<string, unknown> = {};
  for (const p of info.paramSpecs) {
    const value =
      p.in === "path"
        ? raw.path[p.name]
        : p.in === "query"
          ? raw.query[p.name]
          : raw.header(p.name);
    if (value !== undefined) values[key(p)] = value;
  }
  if (!info.paramValidator(values)) {
    const errors = info.paramValidator.errors ?? [];
    // En-tête obligatoire absent : un message dédié, pour que le client sache quoi ajouter.
    const missingHeaders = errors
      .filter((e) => e.keyword === "required")
      .map((e) => info.aliases.get(e.params.missingProperty))
      .filter((name) =>
        info.paramSpecs.some((p) => p.in === "header" && p.name === name),
      );
    if (missingHeaders.length > 0) {
      throw new ApiError(
        400,
        "MISSING_HEADER",
        `L'en-tête ${missingHeaders.join(", ")} est obligatoire pour cette requête.`,
        toDetails(errors, info.aliases),
      );
    }
    throw new ApiError(
      400,
      "INVALID_PARAMETER",
      "Un paramètre de la requête est invalide ou manquant : voir 'details'.",
      toDetails(info.paramValidator.errors ?? [], info.aliases),
    );
  }
  return values;
}

/** Valide un corps JSON déjà lu d'après le contrat. 422 si invalide. */
export function validateBody(operationId: string, body: unknown): void {
  const validate = operationInfo(operationId).bodyValidator;
  if (!validate || validate(body)) return;
  const errors = validate.errors ?? [];
  const emptyCart = errors.some(
    (e) => e.keyword === "minItems" && e.instancePath === "/items",
  );
  throw emptyCart
    ? new ApiError(
        422,
        "EMPTY_CART",
        "Le panier est vide : ajoutez au moins un plat dans 'items'.",
        toDetails(errors),
      )
    : new ApiError(
        422,
        "VALIDATION_FAILED",
        "Le corps de la requête est invalide : voir 'details'.",
        toDetails(errors),
      );
}

const undeclaredStatus = (operationId: string, status: number) => [
  {
    field: "status",
    issue: `statut ${status} non déclaré pour ${operationId}`,
  },
];

/**
 * Contrôle valable pour TOUTE réponse, HTML compris (2.6.0) : le statut est
 * déclaré, et son type de média aussi (`text/html` pour une page,
 * `application/json`) ; une réponse sans corps (302, 204) n'est permise que si
 * le contrat n'en décrit pas. Le corps d'une page n'est pas comparé à un schéma
 * (un document HTML n'en a pas) ; celui d'une réponse JSON l'est par
 * checkResponse. Retourne les écarts, ou null si conforme.
 */
export function checkResponseMediaType(
  operationId: string,
  status: number,
  mediaType: string | null,
): ErrorDetail[] | null {
  if (status >= 500) return null;
  const declared = operationInfo(operationId).responses.get(status);
  if (!declared) return undeclaredStatus(operationId, status);
  if (mediaType === null) {
    if (declared.mediaTypes.length === 0) return null;
    return [
      {
        field: "content-type",
        issue: `réponse sans corps, ${declared.mediaTypes.join(" ou ")} attendu pour le statut ${status} de ${operationId}`,
      },
    ];
  }
  if (declared.mediaTypes.includes(mediaType)) return null;
  return [
    {
      field: "content-type",
      issue: `${mediaType} non déclaré pour le statut ${status} de ${operationId}`,
    },
  ];
}

/**
 * Compare une réponse réelle au contrat. Retourne les écarts, ou null si conforme.
 * Les 5xx ne sont pas déclarés dans le contrat : ils ne sont pas contrôlés.
 */
export function checkResponse(
  operationId: string,
  status: number,
  body: unknown,
): ErrorDetail[] | null {
  if (status >= 500) return null;
  const declared = operationInfo(operationId).responses.get(status);
  if (!declared) return undeclaredStatus(operationId, status);
  const schema = declared.schema;
  if (!schema) return null;
  let validate = responseValidators.get(schema);
  if (!validate) {
    validate = strictAjv.compile(schema);
    responseValidators.set(schema, validate);
  }
  return validate(body) ? null : toDetails(validate.errors ?? []);
}
