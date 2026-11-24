import { AsyncLocalStorage } from "node:async_hooks";
import { PGlite } from "@dotdo/pglite";
import next from "./worker.js";
import wasmModule from "./pglite.wasm";
import prismaCompiler from "./prisma-compiler.wasm";
import migrations from "./migrations.json";

const storage = new AsyncLocalStorage();
globalThis[Symbol.for("chantierlink.sites.request")] = storage;
globalThis[Symbol.for("chantierlink.sites.prismaCompiler")] = prismaCompiler;

const snapshotKey = "_internal/postgres.tar.gz";
const leaseKey = "_internal/database-lease";
const initialLease = new Headers({ "If-None-Match": "*" });
const pause = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function acquireLease(bucket) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const current = await bucket.head(leaseKey);
    const now = Date.now();
    if (!current || Number(current.customMetadata?.expires) <= now) {
      const onlyIf = current ? { etagMatches: current.etag } : initialLease;
      const lease = await bucket.put(leaseKey, crypto.randomUUID(), {
        onlyIf,
        customMetadata: { expires: String(now + 120_000) },
      });
      if (lease) return lease.etag;
    }
    await pause(150 + Math.random() * 100);
  }
  return null;
}

async function releaseLease(bucket, etag) {
  await bucket.put(leaseKey, crypto.randomUUID(), {
    onlyIf: { etagMatches: etag },
    customMetadata: { expires: "0" },
  });
}

let catalog;

async function getCatalog(assets, request) {
  if (!catalog) {
    const response = await assets.fetch(new Request(new URL("/_sites/postgres.data", request.url)));
    if (!response.ok) throw new Error("PostgreSQL catalog is missing");
    catalog = await response.arrayBuffer();
  }
  return new Blob([catalog]);
}

function openDatabase(bucket, state, assets, request) {
  return (async () => {
    const snapshot = await bucket.get(snapshotKey);
    const engine = await PGlite.create({
      wasmModule,
      fsBundle: await getCatalog(assets, request),
      initialMemory: 32 * 1024 * 1024,
      loadDataDir: snapshot ? new Blob([await snapshot.arrayBuffer()]) : undefined,
    });

    state.engine = engine;
    state.snapshotEtag = snapshot?.etag;
    await engine.exec("CREATE TABLE IF NOT EXISTS _sites_migrations (name text PRIMARY KEY)");
    const { rows } = await engine.query("SELECT name FROM _sites_migrations");
    const applied = new Set(rows.map(({ name }) => name));
    const pending = migrations.filter(({ name }) => !applied.has(name));
    if (pending.length > 0) {
      await engine.transaction(async (tx) => {
        for (const { name, sql } of pending) {
          await tx.exec(sql);
          await tx.query("INSERT INTO _sites_migrations (name) VALUES ($1)", [name]);
        }
      });
      state.changed = true;
    }

    for (const method of ["query", "exec"]) {
      const original = engine[method].bind(engine);
      engine[method] = async (sql, ...args) => {
        const result = await original(sql, ...args);
        if (!/^\s*(?:select|show|explain|begin|commit|rollback)\b/i.test(sql)) {
          state.changed = true;
        }
        return result;
      };
    }
    const transaction = engine.transaction.bind(engine);
    engine.transaction = async (...args) => {
      const result = await transaction(...args);
      state.changed = true;
      return result;
    };
    return engine;
  })();
}

function captureResponse(response) {
  const type = response.headers.get("content-type") ?? "";
  if (!response.body || !/^(text\/html|text\/x-component)\b/i.test(type)) {
    return Promise.resolve(response);
  }
  return response.arrayBuffer().then((body) => new Response(body, response));
}

async function fetchRequest(request, env, ctx) {
  const path = new URL(request.url).pathname;
  if (path.startsWith("/_next/static/") || /\.(?:ico|svg|woff2|css|js|webmanifest)$/.test(path)) {
    return next.fetch(request, env, ctx);
  }

  const bucket = env.BUCKET;
  if (!bucket) return new Response("Le stockage du site est indisponible.", { status: 503 });

  const lease = await acquireLease(bucket);
  if (!lease) {
    return new Response("ChantierLink est occupé. Réessaie dans quelques secondes.", {
      status: 503,
      headers: { "Retry-After": "3" },
    });
  }

  const background = [];
  const state = {
    bucket,
    database() {
      return (state.databasePromise ??= openDatabase(bucket, state, env.ASSETS, request));
    },
  };

  try {
    const execution = {
      passThroughOnException: ctx.passThroughOnException.bind(ctx),
      waitUntil(promise) { background.push(promise); },
    };
    const response = await storage.run(state, async () => {
      const rendered = await captureResponse(await next.fetch(request, env, execution));
      for (let offset = 0; offset < background.length;) {
        const pending = background.slice(offset);
        offset = background.length;
        await Promise.allSettled(pending);
      }
      return rendered;
    });

    if (state.changed) {
      const stillHeld = await bucket.head(leaseKey);
      if (stillHeld?.etag !== lease || Number(stillHeld.customMetadata?.expires) <= Date.now()) {
        throw new Error("Database lease expired before saving");
      }
      const onlyIf = state.snapshotEtag ? { etagMatches: state.snapshotEtag } : initialLease;
      const snapshot = await state.engine.dumpDataDir("gzip");
      const updated = await bucket.put(snapshotKey, await snapshot.arrayBuffer(), { onlyIf });
      if (!updated) throw new Error("Database snapshot changed before saving");
    }
    return response;
  } finally {
    try {
      await state.engine?.close();
    } finally {
      await releaseLease(bucket, lease);
    }
  }
}

export default { fetch: fetchRequest };
