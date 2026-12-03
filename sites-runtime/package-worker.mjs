import { cp, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";

const config = JSON.parse(await readFile("wrangler.jsonc", "utf8"));
const manifest = JSON.parse(await readFile(".openai/hosting.json", "utf8"));
if (!manifest.project_id || manifest.r2 !== "BUCKET") {
  throw new Error("Le projet Sites et son stockage R2 doivent être configurés.");
}

await Promise.all([
  rm("dist/server", { force: true, recursive: true }),
  rm("dist/client", { force: true, recursive: true }),
]);
await mkdir("dist/.openai", { recursive: true });

const result = spawnSync(
  "node",
  ["node_modules/wrangler/bin/wrangler.js", "deploy", "--dry-run", "--minify", "--outdir", "dist/server"],
  { stdio: "inherit", env: { ...process.env, WRANGLER_SEND_METRICS: "false" } },
);
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);

await rename("dist/server/sites-worker.js", "dist/server/index.js");
await Promise.all(
  ["README.md", "sites-worker.js.map"].map((name) => rm(`dist/server/${name}`, { force: true })),
);
await Promise.all([
  cp(".open-next/assets", "dist/client", { recursive: true }),
  cp(".openai/hosting.json", "dist/.openai/hosting.json"),
  writeFile(
    "dist/server/wrangler.json",
    JSON.stringify(
      {
        ...config,
        main: "index.js",
        no_bundle: true,
        assets: { ...config.assets, directory: "../client" },
      },
      null,
      2,
    ) + "\n",
  ),
]);
