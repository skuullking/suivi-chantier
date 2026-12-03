/** Run from an independent network: node scripts/check-pilot-http.mjs https://votre-domaine */
const rawUrl = process.argv[2];
const probe = (url) => fetch(url, { redirect: "manual", signal: AbortSignal.timeout(10_000) });

async function check(origin) {
  const checks = [
    [
      "Redirection HTTP → HTTPS",
      async () => {
        const response = await probe(`http://${origin.host}/api/health`);
        return (
          [301, 302, 307, 308].includes(response.status) &&
          new URL(response.headers.get("location") ?? "/", `http://${origin.host}`).href ===
            new URL("/api/health", origin).href
        );
      },
    ],
    [
      "HTTPS et santé PostgreSQL / stockage",
      async () => {
        const response = await probe(new URL("/api/health", origin));
        const body = await response.json();
        return (
          response.ok &&
          body.status === "ok" &&
          body.checks?.database === "ok" &&
          body.checks?.storage === "ok"
        );
      },
    ],
    ["Page d’accueil accessible en HTTPS", async () => (await probe(new URL("/", origin))).status === 200],
    ...["/app", "/w"].map((path) => [
      `Point d’entrée ${path}`,
      async () => {
        const response = await probe(new URL(path, origin));
        const location = response.headers.get("location");
        if (![301, 302, 303, 307, 308].includes(response.status) || !location) return false;
        const next = new URL(location, origin);
        return (
          next.origin === origin.origin &&
          next.pathname === "/connexion" &&
          (await probe(next)).status === 200
        );
      },
    ]),
    [
      "Portail /s refuse un jeton de contrôle invalide",
      async () => {
        const response = await probe(new URL("/s/pilot-readiness-invalid", origin));
        return response.status === 200 && (await response.text()).includes('data-testid="portal-expired"');
      },
    ],
    ...["/dev", "/dev/mails", "/dev/whatsapp", "/dev/inbound-mail"].map((path) => [
      `Simulateur inaccessible : ${path}`,
      async () => (await probe(new URL(path, origin))).status === 404,
    ]),
  ];
  for (const [label, run] of checks) {
    const ok = await run().catch(() => false);
    console[ok ? "log" : "error"](`${ok ? "OK" : "ÉCHEC"} — ${label}`);
    if (!ok) process.exitCode = 1;
  }
}

let url;
try {
  url = new URL(rawUrl ?? "");
  if (
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error();
} catch {
  console.error(
    "Usage : node scripts/check-pilot-http.mjs https://domaine (sans chemin ni port personnalisé)",
  );
  process.exitCode = 1;
}
if (url && !process.exitCode) await check(url);
