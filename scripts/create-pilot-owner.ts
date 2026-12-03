/** Host operator only: create a real pilot owner without enabling public signup or sending a message. */
import { createInterface } from "node:readline";
import { signUpSchema } from "../src/lib/validation/auth";
import { db } from "../src/server/db";
import { env } from "../src/server/env";
import { AppError } from "../src/server/errors";
import { signUp } from "../src/server/services/organizations";

async function main() {
  const [organizationName, name, email, trade = "OTHER"] = process.argv.slice(2);
  if (!organizationName || !name || !email || process.stdin.isTTY) {
    throw new AppError(
      "Usage : create-pilot-owner.ts <entreprise> <nom> <e-mail> [métier], mot de passe sur stdin.",
    );
  }
  if (!env().PILOT_MODE) throw new AppError("Cette commande exige une configuration pilote valide.");
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  let password: string | undefined;
  try {
    for await (const line of lines) {
      password = line;
      break;
    }
  } finally {
    lines.close();
  }
  const parsed = signUpSchema.safeParse({ organizationName, name, email, trade, password });
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
    throw new AppError(issues);
  }
  try {
    await signUp(parsed.data);
    console.log("Compte patron créé. L’inscription publique est toujours fermée.");
  } finally {
    await db.$disconnect();
  }
}

main().catch((error) => {
  console.error(
    error instanceof AppError
      ? error.message
      : "Impossible de créer le compte pilote. Vérifiez la configuration et la base.",
  );
  process.exitCode = 1;
});
