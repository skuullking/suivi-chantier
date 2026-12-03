import type { Env } from "./env";

const sampleValues = new Set([
  "chantierlink",
  "chantierlink-secret",
  "chantierlink-minio-secret",
  "dev-inbound-secret",
  "dev-verify-token",
  "dev-whatsapp-app-secret",
]);

const configured = (value: string | undefined) =>
  Boolean(
    value?.trim() && !sampleValues.has(value.trim()) && !/^(?:change-me|demo-only|build-time|<)/i.test(value),
  );

function isLocalHost(host: string) {
  return (
    !host ||
    host === "localhost" ||
    host === "[::1]" ||
    host === "0.0.0.0" ||
    host.startsWith("127.") ||
    host.endsWith(".localhost") ||
    host.endsWith(".local")
  );
}

function parseUrl(value: string) {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

/** Return variable names and corrective action only; do not print the supplied values or credentials. */
export function pilotConfigIssues(e: Env, raw: NodeJS.ProcessEnv): string[] {
  const issues: string[] = [];
  if (e.NODE_ENV !== "production") issues.push("NODE_ENV : utilisez production");
  if (e.ENABLE_DEV_TOOLS) issues.push("ENABLE_DEV_TOOLS : désactivez les simulateurs /dev");
  if (!["false", "0"].includes(raw.SEED_DEMO ?? ""))
    issues.push("SEED_DEMO : définissez false explicitement");
  if (e.SIGN_UP_ENABLED) issues.push("SIGN_UP_ENABLED : fermez les inscriptions publiques");
  if (e.JOBS_MODE !== "queue") issues.push("JOBS_MODE : utilisez queue avec le worker Docker");

  const app = parseUrl(e.APP_URL);
  if (
    !app ||
    app.protocol !== "https:" ||
    isLocalHost(app.hostname) ||
    !app.hostname.includes(".") ||
    app.port ||
    app.username ||
    app.password ||
    app.search ||
    app.hash ||
    app.pathname !== "/"
  ) {
    issues.push("APP_URL : configurez une origine publique HTTPS sans chemin ni identifiants");
  }
  if (app && raw.SITE_ADDRESS !== app.host) {
    issues.push("SITE_ADDRESS : utilisez le même hôte que APP_URL, sans https://");
  }
  if (!configured(e.APP_SECRET)) issues.push("APP_SECRET : remplacez le secret d'exemple");

  const db = parseUrl(e.DATABASE_URL);
  if (
    !db ||
    !["postgresql:", "postgres:"].includes(db.protocol) ||
    !db.hostname ||
    !db.username ||
    !configured(db.password)
  ) {
    issues.push("DATABASE_URL : configurez PostgreSQL avec un mot de passe non simulé");
  }
  if (!configured(raw.POSTGRES_PASSWORD))
    issues.push("POSTGRES_PASSWORD : remplacez le mot de passe d'exemple");
  if (e.STORAGE_DRIVER !== "s3") issues.push("STORAGE_DRIVER : utilisez le stockage persistant S3 / MinIO");
  if (!configured(e.S3_ACCESS_KEY_ID) && e.S3_ACCESS_KEY_ID !== raw.MINIO_ROOT_USER) {
    issues.push("S3_ACCESS_KEY_ID : configurez une clé S3");
  }
  if (!e.S3_ACCESS_KEY_ID?.trim() || !configured(e.S3_SECRET_ACCESS_KEY)) {
    issues.push("S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY : configurez les identifiants du stockage");
  }
  if (!configured(raw.MINIO_ROOT_PASSWORD))
    issues.push("MINIO_ROOT_PASSWORD : remplacez le mot de passe d'exemple");

  const smtpHost = e.SMTP_HOST.trim().toLowerCase().replace(/\.$/, "");
  if (
    e.MAIL_DRIVER !== "smtp" ||
    isLocalHost(smtpHost) ||
    !smtpHost.includes(".") ||
    /(?:^|\.)(?:mailpit|mailhog|mailcatcher)(?:\.|$)/.test(smtpHost)
  ) {
    issues.push("MAIL_DRIVER / SMTP_HOST : configurez un vrai relais SMTP");
  }
  if (/\.local(?:[>\s]|$)/i.test(e.MAIL_FROM) || !raw.MAIL_FROM?.includes("@")) {
    issues.push("MAIL_FROM : configurez une adresse expéditrice réelle");
  }
  if (isLocalHost(e.INBOUND_MAIL_DOMAIN.toLowerCase()) || !configured(e.INBOUND_MAIL_SECRET)) {
    issues.push("INBOUND_MAIL_DOMAIN / INBOUND_MAIL_SECRET : configurez un domaine et un secret réels");
  }

  if (e.WHATSAPP_PROVIDER === "mock") {
    issues.push("WHATSAPP_PROVIDER : utilisez meta ou disabled pour un pilote sans Meta");
  } else if (
    e.WHATSAPP_PROVIDER === "meta" &&
    [
      e.WHATSAPP_ACCESS_TOKEN,
      e.WHATSAPP_PHONE_NUMBER_ID,
      e.WHATSAPP_VERIFY_TOKEN,
      e.WHATSAPP_APP_SECRET,
    ].some((value) => !configured(value))
  ) {
    issues.push("WHATSAPP_PROVIDER=meta : renseignez les quatre identifiants et secrets Meta");
  }
  if (e.TRANSCRIPTION_PROVIDER !== "whisper") issues.push("TRANSCRIPTION_PROVIDER : utilisez whisper");
  const whisper = parseUrl(e.WHISPER_API_URL);
  const llm = parseUrl(e.LLM_API_URL);
  if (
    e.TRANSCRIPTION_PROVIDER === "whisper" &&
    (!whisper ||
      !["http:", "https:"].includes(whisper.protocol) ||
      (whisper.hostname === "api.openai.com" && !configured(e.WHISPER_API_KEY)))
  ) {
    issues.push("WHISPER_API_URL / WHISPER_API_KEY : configurez un service réel et sa clé si requise");
  }
  if (
    e.LLM_PROVIDER === "mock" ||
    (e.LLM_PROVIDER === "anthropic" && !configured(e.ANTHROPIC_API_KEY)) ||
    (e.LLM_PROVIDER === "openai" &&
      (!llm ||
        !["http:", "https:"].includes(llm.protocol) ||
        (llm.protocol === "https:" && !configured(e.LLM_API_KEY))))
  ) {
    issues.push("LLM_PROVIDER : configurez anthropic ou openai et la clé requise, sans repli simulé");
  }
  if (e.OCR_PROVIDER !== "tesseract") issues.push("OCR_PROVIDER : utilisez tesseract");
  if (
    e.BILLING_ENABLED &&
    (e.BILLING_PROVIDER !== "stripe" ||
      [
        e.STRIPE_SECRET_KEY,
        e.STRIPE_WEBHOOK_SECRET,
        e.STRIPE_PRICE_SOLO,
        e.STRIPE_PRICE_TEAM,
        e.STRIPE_PRICE_PRO,
      ].some((value) => !configured(value)) ||
      !/^[sr]k_live_/.test(e.STRIPE_SECRET_KEY ?? ""))
  ) {
    issues.push("BILLING_PROVIDER : désactivez la facturation ou configurez Stripe en mode réel");
  }
  return issues;
}
