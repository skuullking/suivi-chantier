import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { billingActionsEnabled, env, resetEnvCache } from "@/server/env";

const demo = parseEnv(readFileSync(new URL("../../docker/app.env", import.meta.url), "utf8"));
const pilot = {
  ...demo,
  NODE_ENV: "production",
  APP_URL: "https://chantier.example.test",
  SITE_ADDRESS: "chantier.example.test",
  APP_SECRET: "long-test-secret-for-ouvrivo-pilot-do-not-use-for-production",
  ENABLE_DEV_TOOLS: "false",
  SIGN_UP_ENABLED: "false",
  SEED_DEMO: "false",
  POSTGRES_PASSWORD: "fixture-password-for-postgres",
  DATABASE_URL: "postgresql://chantierlink:fixture-password-for-postgres@postgres:5432/chantierlink",
  MINIO_ROOT_PASSWORD: "fixture-password-for-minio",
  S3_SECRET_ACCESS_KEY: "fixture-password-for-minio",
  MAIL_FROM: "Ouvrivo <no-reply@example.test>",
  SMTP_HOST: "smtp.example.test",
  INBOUND_MAIL_DOMAIN: "inbound.example.test",
  INBOUND_MAIL_SECRET: "fixture-secret-for-inbound",
  WHATSAPP_PROVIDER: "disabled",
  TRANSCRIPTION_PROVIDER: "whisper",
  WHISPER_API_KEY: "fixture-whisper-key",
  LLM_PROVIDER: "anthropic",
  ANTHROPIC_API_KEY: "fixture-llm-key",
  OCR_PROVIDER: "tesseract",
  BILLING_ENABLED: "false",
  PILOT_MODE: "true",
};

function setConfiguration(values: Record<string, string>) {
  for (const [key, value] of Object.entries(values)) vi.stubEnv(key, value);
  resetEnvCache();
}

afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvCache();
});

describe("configuration du pilote Docker", () => {
  it("conserve le mode démo par défaut", () => {
    setConfiguration({ ...demo, PILOT_MODE: "false" });
    expect(env().ENABLE_DEV_TOOLS).toBe(true);
    expect(env().LLM_PROVIDER).toBe("mock");
    expect(billingActionsEnabled()).toBe(true);
  });

  it("refuse les valeurs Docker de démonstration sans imprimer les secrets", () => {
    setConfiguration({ ...demo, PILOT_MODE: "true" });
    const parse = () => env();
    for (const variable of [
      "APP_URL",
      "APP_SECRET",
      "ENABLE_DEV_TOOLS",
      "SEED_DEMO",
      "SIGN_UP_ENABLED",
      "DATABASE_URL",
      "S3_SECRET_ACCESS_KEY",
      "SMTP_HOST",
      "INBOUND_MAIL_SECRET",
      "WHATSAPP_PROVIDER",
      "TRANSCRIPTION_PROVIDER",
      "LLM_PROVIDER",
      "OCR_PROVIDER",
    ]) {
      expect(parse).toThrow(variable);
    }
    expect(parse).not.toThrow(demo.APP_SECRET);
    expect(parse).not.toThrow(demo.S3_SECRET_ACCESS_KEY);
  });

  it("accepte explicitement un pilote sans Meta et sans facturation", () => {
    setConfiguration(pilot);
    expect(env()).toMatchObject({ PILOT_MODE: true, WHATSAPP_PROVIDER: "disabled", BILLING_ENABLED: false });
    expect(billingActionsEnabled()).toBe(false);
  });

  it.each([
    [{ WHATSAPP_PROVIDER: "meta" }, "WHATSAPP_PROVIDER=meta"],
    [{ LLM_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "" }, "LLM_PROVIDER"],
    [{ LLM_PROVIDER: "openai", LLM_API_KEY: "" }, "LLM_PROVIDER"],
    [{ WHISPER_API_KEY: "" }, "WHISPER_API_KEY"],
    [{ SMTP_HOST: "MAILPIT.EXAMPLE.TEST." }, "SMTP_HOST"],
    [{ SITE_ADDRESS: "different.example.test" }, "SITE_ADDRESS"],
    [{ SEED_DEMO: "" }, "SEED_DEMO"],
    [
      { BILLING_ENABLED: "true", BILLING_PROVIDER: "stripe", STRIPE_SECRET_KEY: "sk_test_dummy" },
      "BILLING_PROVIDER",
    ],
  ])("rejette la configuration partielle %j", (change, issue) => {
    setConfiguration({ ...pilot, ...change });
    expect(() => env()).toThrow(issue);
  });
});
