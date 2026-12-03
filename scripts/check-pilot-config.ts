import { env } from "../src/server/env";

try {
  if (!env().PILOT_MODE) throw new Error("PILOT_MODE : le contrôle attend la configuration pilote.");
  console.log("Configuration du pilote validée (aucune livraison externe testée).");
} catch (error) {
  console.error(error instanceof Error ? error.message : "Configuration du pilote invalide.");
  process.exitCode = 1;
}
