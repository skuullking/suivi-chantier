import { Buffer } from "node:buffer";
import { wasm as compiler } from "@prisma/client/runtime/query_compiler_fast_bg.postgresql.wasm-base64.mjs";
import { copyFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises";

function adaptSearch(sql) {
  // Use immutable SQL functions and generated columns. The Workers PostgreSQL
  // build cannot load extensions or the PL/pgSQL trigger language at runtime.
  const triggers = {
    client: ["Client", "Client_searchVector_idx"],
    site: ["Site", "Site_searchVector_idx"],
    document: ["Document", "Document_searchVector_idx"],
  };
  return sql
    .replace("CREATE EXTENSION IF NOT EXISTS unaccent;", "")
    .replace(
      "public.unaccent('public.unaccent'::regdictionary, $1)",
      "replace(replace(replace(replace(regexp_replace(normalize($1, NFD), U&'[\\0300-\\036F]', '', 'g'), 'œ', 'oe'), 'Œ', 'OE'), 'æ', 'ae'), 'Æ', 'AE')",
    )
    .replace(
      /CREATE OR REPLACE FUNCTION (client|site|document)_search_vector_update\(\) RETURNS trigger LANGUAGE plpgsql AS \$\$\s*BEGIN\s*NEW\."searchVector" :=\s*([\s\S]+?);\s*RETURN NEW;\s*END \$\$;\s*CREATE TRIGGER \w+ BEFORE INSERT OR UPDATE ON "\w+"\s*FOR EACH ROW EXECUTE FUNCTION \w+\(\);/g,
      (_match, kind, expression) => {
        const [table, index] = triggers[kind];
        const generated = expression
          .replaceAll("NEW.", "")
          .replaceAll("array_to_string(", "search_array_text(");
        return `ALTER TABLE "${table}" DROP COLUMN "searchVector";
ALTER TABLE "${table}" ADD COLUMN "searchVector" tsvector GENERATED ALWAYS AS (${generated}) STORED;
CREATE INDEX "${index}" ON "${table}" USING GIN ("searchVector");`;
      },
    );
}

const migrations = [];
for (const name of (await readdir("prisma/migrations")).sort()) {
  if (!/^\d+_/.test(name)) continue;
  let sql = await readFile(`prisma/migrations/${name}/migration.sql`, "utf8");
  if (sql.includes("CREATE EXTENSION IF NOT EXISTS unaccent;")) {
    sql = adaptSearch(
      sql.replace(
        "CREATE EXTENSION IF NOT EXISTS unaccent;",
        () => `CREATE FUNCTION search_array_text(value text[], delimiter text) RETURNS text
        LANGUAGE sql IMMUTABLE STRICT AS $$ SELECT array_to_string(value, delimiter) $$;
      CREATE EXTENSION IF NOT EXISTS unaccent;`,
      ),
    );
  }
  migrations.push({ name, sql });
}

// The adapter may receive the cookie parser as named ESM exports.
const middlewareFile = ".open-next/middleware/handler.mjs";
const middleware = await readFile(middlewareFile, "utf8");
const compatibleMiddleware = middleware.replace(
  /\b(import_cookie\d*)\.default\.(parse|serialize)\(/g,
  "($1.default ?? $1).$2(",
);
if (middleware !== compatibleMiddleware) await writeFile(middlewareFile, compatibleMiddleware);

await mkdir(".open-next/assets/_sites", { recursive: true });
await Promise.all([
  copyFile("sites-runtime/worker.mjs", ".open-next/sites-worker.mjs"),
  copyFile("node_modules/@dotdo/pglite/dist/pglite.wasm", ".open-next/pglite.wasm"),
  copyFile("node_modules/@dotdo/pglite/dist/pglite.data", ".open-next/assets/_sites/postgres.data"),
  writeFile(".open-next/migrations.json", JSON.stringify(migrations)),
  writeFile(".open-next/prisma-compiler.wasm", Buffer.from(compiler, "base64")),
]);
