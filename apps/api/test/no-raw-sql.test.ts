// biome-ignore-all lint/suspicious/noTemplateCurlyInString: les exemples du témoin sont du code source analysé, pas des gabarits.
import { describe, expect, test } from "bun:test";
import { Glob } from "bun";
import ts from "typescript";

// Étape 8 du bloc 2 : aucune requête n'est construite en collant du texte.
// Garde-fou automatique : on lit le code de l'API (src, db, scripts) avec
// l'analyseur de TypeScript (déjà installé pour `tsc`, aucune dépendance de plus)
// et on refuse trois formes :
//   1. `.unsafe(...)` : la seule méthode de Bun.sql qui exécute du texte brut ;
//   2. un gabarit NON étiqueté qui contient un mot-clé SQL et un `${...}` ;
//   3. une concaténation `+` dont un morceau est un texte contenant un mot-clé SQL.
// Un gabarit étiqueté `sql`...`` est accepté : chaque `${...}` y devient un
// paramètre envoyé à part, jamais du SQL. C'est une HEURISTIQUE (voir D34).

const SQL_KEYWORD = /\b(SELECT|INSERT|UPDATE|DELETE)\b/i;

// Exceptions connues, avec leur nombre exact : une de plus fait échouer le test.
// db/seed.ts exécute db/seed.sql, un fichier du dépôt ; aucune entrée client.
const ALLOWED_UNSAFE: Record<string, number> = { "db/seed.ts": 1 };

type Finding = { file: string; line: number; rule: string; code: string };

/** Les textes d'un littéral : morceaux fixes d'un gabarit, ou chaîne simple. */
function literalText(node: ts.Node): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  if (ts.isTemplateExpression(node)) {
    return [
      node.head.text,
      ...node.templateSpans.map((s) => s.literal.text),
    ].join(" ");
  }
  return null;
}

export function findRawSql(file: string, source: string): Finding[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const findings: Finding[] = [];
  const report = (node: ts.Node, rule: string) =>
    findings.push({
      file,
      line: tree.getLineAndCharacterOfPosition(node.getStart()).line + 1,
      rule,
      code: node.getText().split("\n")[0] ?? "",
    });

  const visit = (node: ts.Node) => {
    // 1. sql.unsafe(...), tx.unsafe(...), sql["unsafe"](...), etc.
    if (
      ts.isCallExpression(node) &&
      ((ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "unsafe") ||
        (ts.isElementAccessExpression(node.expression) &&
          ts.isStringLiteralLike(node.expression.argumentExpression) &&
          node.expression.argumentExpression.text === "unsafe"))
    ) {
      report(node, "appel à .unsafe()");
    }
    // 2. `SELECT ... ${x}` sans étiquette : le texte de x est collé dans le SQL.
    if (
      ts.isTemplateExpression(node) &&
      !ts.isTaggedTemplateExpression(node.parent) &&
      SQL_KEYWORD.test(literalText(node) ?? "")
    ) {
      report(node, "gabarit SQL non étiqueté");
    }
    // 3. "SELECT ... " + x (ou x + " WHERE ..."), et query += x.
    if (
      ts.isBinaryExpression(node) &&
      (node.operatorToken.kind === ts.SyntaxKind.PlusToken ||
        node.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken) &&
      [node.left, node.right].some((side) =>
        SQL_KEYWORD.test(literalText(side) ?? ""),
      )
    ) {
      report(node, "SQL construit par concaténation (+)");
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return findings;
}

// import.meta.dir est un chemin, pas une URL : un dossier avec une espace ou
// un accent (« Mes Projets ») ne devient pas « Mes%20Projets ».
const root = `${import.meta.dir}/../`;

async function scanProject() {
  const files = [
    ...new Glob("{src,db,scripts}/**/*.ts").scanSync({ cwd: root }),
  ].sort();
  const findings: Finding[] = [];
  for (const file of files) {
    findings.push(...findRawSql(file, await Bun.file(root + file).text()));
  }
  return { files, findings };
}

describe("aucune requête construite en collant du texte (bloc 2, étape 8)", () => {
  test("témoin : le détecteur trouve les trois formes interdites et accepte sql`...`", () => {
    const bad = [
      'await sql.unsafe("SELECT id FROM restaurants WHERE name = \'" + q + "\'");',
      "const query = `SELECT id FROM restaurants WHERE name = '${q}'`;",
      'const query = "DELETE FROM orders WHERE id = " + id;',
      'query += "SELECT id FROM restaurants"; await sql["unsafe"](query);',
    ].join("\n");
    expect(findRawSql("exemple.ts", bad).map((f) => [f.line, f.rule])).toEqual([
      [1, "appel à .unsafe()"],
      [1, "SQL construit par concaténation (+)"],
      [2, "gabarit SQL non étiqueté"],
      [3, "SQL construit par concaténation (+)"],
      [4, "SQL construit par concaténation (+)"],
      [4, "appel à .unsafe()"],
    ]);
    const good = [
      "await sql`SELECT id FROM restaurants WHERE name ILIKE ${pattern}`;",
      "await sql`SELECT id FROM users WHERE id = ${id} ${admin ? sql`` : sql`AND id = ${me}`}`;",
      "const message = `Statut actuel : ${status}`;",
    ].join("\n");
    expect(findRawSql("exemple.ts", good)).toEqual([]);
  });

  test("le code de l'API ne construit aucune requête SQL avec du texte", async () => {
    const { files, findings } = await scanProject();
    // Témoin : le parcours a bien lu les fichiers qui contiennent des requêtes.
    expect(files).toContain("src/routes/restaurants.ts");
    expect(files).toContain("src/routes/orders.ts");
    expect(files).toContain("db/seed.ts");

    const unsafeByFile: Record<string, number> = {};
    const unexpected = findings.filter((f) => {
      if (f.rule !== "appel à .unsafe()") return true;
      unsafeByFile[f.file] = (unsafeByFile[f.file] ?? 0) + 1;
      return (unsafeByFile[f.file] ?? 0) > (ALLOWED_UNSAFE[f.file] ?? 0);
    });
    expect(unexpected).toEqual([]);
    // L'exception connue est toujours là, et une seule fois : si elle disparaît,
    // la liste ALLOWED_UNSAFE doit être raccourcie, pas oubliée.
    expect(unsafeByFile).toEqual(ALLOWED_UNSAFE);
  });
});
