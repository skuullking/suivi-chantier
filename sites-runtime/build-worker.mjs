import { spawnSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";

const path = "src/generated/prisma/internal/class.ts";
const original = await readFile(path, "utf8");
const section = /  getQueryCompilerWasmModule: async \(\) => \{[\s\S]*?^  \},$/m;
if (!section.test(original)) throw new Error("Prisma compiler entrypoint changed.");

const generated = original.replace(
  section,
  `  getQueryCompilerWasmModule: async () => {
    const workerCompiler = Reflect.get(globalThis, Symbol.for("chantierlink.sites.prismaCompiler"))
    if (!workerCompiler) throw new Error("Prisma Worker module is missing")
    return workerCompiler
  },`,
);

try {
  await writeFile(path, generated);
  const result = spawnSync(process.execPath, ["node_modules/next/dist/bin/next", "build", "--webpack"], {
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  await writeFile(path, original);
}
