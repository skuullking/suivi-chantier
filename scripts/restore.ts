/**
 * Restores a trusted archive from `pnpm backup` into an already migrated database of the same version
 * and its storage. Stop all writers first. `--verify` rereads the restored storage and checks row counts.
 *
 *   pnpm restore backups/chantierlink-20261122-031500.tar.gz --yes --verify
 */
import "dotenv/config";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import pg from "pg";
import { storage } from "@/server/adapters/storage";
import { assertSafeKey } from "@/server/adapters/storage/types";

const BATCH = 500;
const MIGRATIONS = "_prisma_migrations";
const safeTableName = /^[A-Za-z_][A-Za-z0-9_]*$/;

type Manifest = { format: 1; createdAt: string; tables: Record<string, number>; files: number };
type Migration = {
  migration_name: string;
  checksum: string;
  finished_at: string | null;
  rolled_back_at: string | null;
};

async function* walk(dir: string, base = ""): AsyncGenerator<string> {
  const entries = await readdir(dir, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (!base && error.code === "ENOENT") return [];
    throw error;
  });
  for (const entry of entries) {
    const rel = base ? `${base}/${entry.name}` : entry.name;
    if (entry.isDirectory()) yield* walk(path.join(dir, entry.name), rel);
    else if (entry.isFile()) yield rel;
    else throw new Error("L’archive contient un type de fichier inattendu.");
  }
}

function nonnegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function readManifest(input: string): Manifest {
  const value = JSON.parse(input) as Partial<Manifest> | null;
  if (
    !value ||
    value.format !== 1 ||
    typeof value.createdAt !== "string" ||
    !value.tables ||
    typeof value.tables !== "object" ||
    Array.isArray(value.tables) ||
    !nonnegativeInt(value.files) ||
    !Object.entries(value.tables).every(([name, count]) => safeTableName.test(name) && nonnegativeInt(count))
  ) {
    throw new Error("Manifeste de sauvegarde invalide.");
  }
  return value as Manifest;
}

async function sha256(stream: AsyncIterable<Buffer>): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest("hex");
}

function migrationVersions(rows: Migration[]) {
  return rows
    .filter((row) => row.finished_at && !row.rolled_back_at)
    .map((row) => `${row.migration_name}:${row.checksum}`)
    .sort()
    .join("\n");
}

async function main() {
  const archive = process.argv[2];
  const verify = process.argv.includes("--verify");
  if (!archive || !process.argv.includes("--yes")) {
    console.error(
      "Usage : pnpm restore <archive.tar.gz> --yes [--verify] (remplace TOUTES les données actuelles)",
    );
    process.exitCode = 1;
    return;
  }
  await stat(archive);
  const url =
    process.env.DATABASE_URL ?? "postgresql://chantierlink:chantierlink@localhost:5433/chantierlink";
  const work = await mkdtemp(path.join(os.tmpdir(), "chantierlink-restore-"));
  const client = new pg.Client({ connectionString: url });

  try {
    execFileSync("tar", ["-xzf", path.relative(work, path.resolve(archive)).split(path.sep).join("/")], {
      cwd: work,
      stdio: "inherit",
    });
    const manifest = readManifest(await readFile(path.join(work, "backup.json"), "utf8"));
    const dbDir = path.join(work, "db");
    const dbFiles = await readdir(dbDir, { withFileTypes: true });
    const archiveTables = Object.keys(manifest.tables).sort();
    if (
      !archiveTables.includes(MIGRATIONS) ||
      archiveTables.map((t) => `${t}.ndjson`).join("\n") !==
        dbFiles
          .filter((entry) => entry.isFile())
          .map((entry) => entry.name)
          .sort()
          .join("\n")
    ) {
      throw new Error("Les tables de l’archive ne correspondent pas au manifeste.");
    }
    const filesDir = path.join(work, "files");
    const keys: string[] = [];
    for await (const key of walk(filesDir)) {
      assertSafeKey(key);
      keys.push(key);
    }
    if (keys.length !== manifest.files)
      throw new Error("Le nombre de fichiers ne correspond pas au manifeste.");

    console.log(`Sauvegarde du ${manifest.createdAt}`);
    await client.connect();
    const current = (
      await client.query<{ tablename: string }>(
        "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename",
      )
    ).rows
      .map((r) => r.tablename)
      .sort();
    if (current.join("\n") !== archiveTables.join("\n")) {
      throw new Error("Les tables diffèrent : utilisez la même version d’Ouvrivo que la sauvegarde.");
    }
    const archivedMigrations = (await readFile(path.join(dbDir, `${MIGRATIONS}.ndjson`), "utf8"))
      .split("\n")
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line) as Migration);
    const currentMigrations = (
      await client.query<Migration>(
        'SELECT migration_name, checksum, finished_at, rolled_back_at FROM public."_prisma_migrations"',
      )
    ).rows;
    if (
      !currentMigrations.length ||
      migrationVersions(archivedMigrations) !== migrationVersions(currentMigrations)
    ) {
      throw new Error("Les migrations diffèrent : utilisez la même version d’Ouvrivo que la sauvegarde.");
    }

    console.log("⏳ Base de données…");
    const tables = archiveTables.filter((name) => name !== MIGRATIONS);
    await client.query("BEGIN");
    try {
      // Foreign keys and triggers are disabled during the load (rows are restored exactly as saved).
      await client.query("SET LOCAL session_replication_role = replica");
      await client.query(`TRUNCATE ${tables.map((table) => `public."${table}"`).join(", ")} CASCADE`);
      for (const table of tables) {
        const lines = createInterface({
          input: createReadStream(path.join(dbDir, `${table}.ndjson`), "utf8"),
          crlfDelay: Infinity,
        });
        let batch: string[] = [];
        let inserted = 0;
        const flush = async () => {
          if (!batch.length) return;
          const result = await client.query(
            `INSERT INTO public."${table}" SELECT * FROM json_populate_recordset(NULL::public."${table}", $1::json)`,
            [`[${batch.join(",")}]`],
          );
          inserted += result.rowCount ?? 0;
          batch = [];
        };
        for await (const line of lines) {
          if (!line.trim()) continue;
          batch.push(line);
          if (batch.length >= BATCH) await flush();
        }
        await flush();
        if (inserted !== manifest.tables[table]) {
          throw new Error(`Nombre de lignes inattendu dans la table ${table} : restauration annulée.`);
        }
        if (verify) {
          const count = (await client.query<{ count: string }>(`SELECT count(*) FROM public."${table}"`))
            .rows[0]?.count;
          if (count !== String(inserted))
            throw new Error(`Relecture PostgreSQL incorrecte dans la table ${table}.`);
        }
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    }

    console.log("⏳ Fichiers…");
    for (const key of keys) {
      const file = path.join(filesDir, ...key.split("/"));
      await storage().put(key, await readFile(file), "application/octet-stream");
      if (verify) {
        const restored = await storage().getStream(key);
        if ((await sha256(restored.stream)) !== (await sha256(createReadStream(file)))) {
          throw new Error("Un fichier relu depuis le stockage diffère de l’archive.");
        }
      }
    }
    console.log(
      `✔ Restauration terminée (${tables.length} tables, ${keys.length} fichiers${verify ? ", relecture vérifiée" : ""}).`,
    );
  } finally {
    await client.end().catch(() => {});
    await rm(work, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error("✘ Restauration impossible :", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
