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

async function acquireLease(bucket, deadline, signal) {
  while (Date.now() < deadline && !signal.aborted) {
    const current = await bucket.head(leaseKey);
    const now = Date.now();
    if (!current || Number(current.customMetadata?.expires) <= now) {
      const onlyIf = current ? { etagMatches: current.etag } : initialLease;
      const lease = await bucket.put(leaseKey, crypto.randomUUID(), {
        onlyIf,
        customMetadata: { expires: String(now + 120_000) },
      });
      if (lease) return { etag: lease.etag, expires: now + 120_000 };
    }
    await pause(60 + Math.random() * 85);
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
let idleDatabase;
let databaseInUse = false;

// Limit PostgreSQL to one active instance per isolate. Each request waits on
// its own timer instead of awaiting another request's I/O.
async function enterDatabaseLane(deadline, signal) {
  while (Date.now() < deadline && !signal.aborted) {
    if (!databaseInUse) {
      databaseInUse = true;
      return true;
    }
    await pause(25);
  }
  return false;
}

async function getCatalog(assets, request) {
  if (!catalog) {
    const response = await assets.fetch(new Request(new URL("/_sites/postgres.data", request.url)));
    if (!response.ok) throw new Error("PostgreSQL catalog is missing");
    catalog = await response.blob();
  }
  return catalog;
}

function trackChanges(engine) {
  const watch = (target, method, changes) => {
    const original = target[method];
    target[method] = async function (sql, ...args) {
      const result = await original.call(this, sql, ...args);
      if (!/^\s*(?:select|show|explain|begin|commit|rollback)\b/i.test(sql)) changes();
      return result;
    };
    return () => {
      target[method] = original;
    };
  };
  for (const method of ["query", "exec"]) {
    watch(engine, method, () => {
      const state = storage.getStore();
      if (state?.ready && state.engine === engine) state.changed = true;
    });
  }

  const transaction = engine.transaction;
  engine.transaction = async function (run, ...args) {
    let changed = false;
    const result = await transaction.call(
      this,
      async (tx) => {
        const recordChange = () => {
          changed = true;
        };
        const restoreQuery = watch(tx, "query", recordChange);
        const restoreExec = watch(tx, "exec", recordChange);
        try {
          return await run(tx);
        } finally {
          restoreQuery();
          restoreExec();
        }
      },
      ...args,
    );
    const state = storage.getStore();
    if (changed && state?.ready && state.engine === engine) state.changed = true;
    return result;
  };
}

async function ensureLease(state, deadline, signal) {
  state.lease ??= await acquireLease(state.bucket, deadline, signal);
  if (!state.lease) {
    state.busy = true;
    throw new Error("Ouvrivo database is busy");
  }
}

async function loadDatabase(state, assets, request, deadline) {
  const { bucket } = state;
  let cached = idleDatabase;
  const snapshot = cached
    ? await bucket.get(snapshotKey, { onlyIf: { etagDoesNotMatch: cached.etag } })
    : await bucket.get(snapshotKey);
  if (!snapshot && !state.lease) {
    await ensureLease(state, deadline, request.signal);
    return loadDatabase(state, assets, request, deadline);
  }
  idleDatabase = undefined;

  if (cached && snapshot?.etag === cached.etag && !("body" in snapshot)) {
    state.engine = cached.engine;
    state.snapshotEtag = cached.etag;
    if (cached.readOnly !== state.readOnly) {
      await state.engine.exec(`SET default_transaction_read_only = ${state.readOnly ? "on" : "off"}`);
    }
    state.ready = true;
    return state.engine;
  }

  await cached?.engine.close();
  cached = undefined;
  const engine = await PGlite.create({
    wasmModule,
    fsBundle: await getCatalog(assets, request),
    initialMemory: 16 * 1024 * 1024,
    loadDataDir: snapshot ? new Blob([await snapshot.arrayBuffer()]) : undefined,
  });

  state.engine = engine;
  state.snapshotEtag = snapshot?.etag;
  const migrationsTable = await engine.query("SELECT to_regclass('_sites_migrations') IS NOT NULL AS exists");
  const applied = migrationsTable.rows[0].exists
    ? new Set((await engine.query("SELECT name FROM _sites_migrations")).rows.map(({ name }) => name))
    : new Set();
  const pending = migrations.filter(({ name }) => !applied.has(name));
  if (pending.length > 0 && !state.lease) {
    await engine.close();
    state.engine = undefined;
    await ensureLease(state, deadline, request.signal);
    return loadDatabase(state, assets, request, deadline);
  }
  if (pending.length > 0) {
    await engine.transaction(async (tx) => {
      await tx.exec("CREATE TABLE IF NOT EXISTS _sites_migrations (name text PRIMARY KEY)");
      for (const { name, sql } of pending) {
        await tx.exec(sql);
        await tx.query("INSERT INTO _sites_migrations (name) VALUES ($1)", [name]);
      }
    });
    state.changed = true;
    state.readOnly = false;
  }

  if (state.readOnly) await engine.exec("SET default_transaction_read_only = on");
  trackChanges(engine);
  state.ready = true;
  return engine;
}

async function openDatabase(state, assets, request) {
  const deadline = Date.now() + 30_000;
  state.inLane = await enterDatabaseLane(deadline, request.signal);
  if (!state.inLane) {
    state.busy = true;
    throw new Error("Ouvrivo database is busy");
  }
  if (!state.readOnly) await ensureLease(state, deadline, request.signal);
  return loadDatabase(state, assets, request, deadline);
}

function captureResponse(response) {
  const type = response.headers.get("content-type") ?? "";
  if (!response.body || !/^(text\/html|text\/x-component)\b/i.test(type)) {
    return Promise.resolve(response);
  }
  return response.arrayBuffer().then((body) => new Response(body, response));
}

function requestState(request, env, readOnly) {
  const state = {
    bucket: env.BUCKET,
    readOnly,
    database() {
      if (state.finished) throw new Error("Ouvrivo request has ended");
      return (state.databasePromise ??= openDatabase(state, env.ASSETS, request));
    },
  };
  return state;
}

async function runRequest(state, render) {
  const { bucket } = state;
  try {
    const result = await storage.run(state, render);
    if (state.changed) {
      const stillHeld = await bucket.head(leaseKey);
      if (stillHeld?.etag !== state.lease?.etag || !state.lease || Date.now() >= state.lease.expires) {
        throw new Error("Database lease expired before saving");
      }
      const onlyIf = state.snapshotEtag ? { etagMatches: state.snapshotEtag } : initialLease;
      const snapshot = await state.engine.dumpDataDir("gzip");
      const updated = await bucket.put(snapshotKey, await snapshot.arrayBuffer(), { onlyIf });
      if (!updated) throw new Error("Database snapshot changed before saving");
      state.snapshotEtag = updated.etag;
    }
    if (state.ready && state.snapshotEtag && (!state.lease || Date.now() < state.lease.expires)) {
      idleDatabase = { engine: state.engine, etag: state.snapshotEtag, readOnly: state.readOnly };
      state.engine = undefined;
    }
    return result;
  } finally {
    state.finished = true;
    try {
      try {
        await state.prisma?.$disconnect();
      } finally {
        await state.engine?.close();
      }
    } finally {
      try {
        if (state.lease) await releaseLease(bucket, state.lease.etag);
      } finally {
        if (state.inLane) databaseInUse = false;
      }
    }
  }
}

async function fetchRequest(request, env, ctx) {
  const path = new URL(request.url).pathname;
  if (path.startsWith("/_next/static/") || /\.(?:ico|svg|woff2|css|js|webmanifest)$/.test(path)) {
    return next.fetch(request, env, ctx);
  }

  if (!env.BUCKET) return new Response("Le stockage du site est indisponible.", { status: 503 });

  // The customer portal (/s) tracks visits and enforces a database rate limit.
  const readOnly =
    request.method === "GET" &&
    (/^\/(?:app|w)(?:\/|$)/.test(path) || path === "/api/health" || path === "/api/search");
  const state = requestState(request, env, readOnly);
  const maintenance = [];
  if (readOnly) state.deferWrite = (callback) => maintenance.push(callback);

  const background = [];
  const execution = {
    passThroughOnException: ctx.passThroughOnException.bind(ctx),
    waitUntil(promise) {
      background.push(promise);
    },
  };

  try {
    const response = await runRequest(state, async () => {
      const rendered = await captureResponse(await next.fetch(request, env, execution));
      for (let offset = 0; offset < background.length;) {
        const pending = background.slice(offset);
        offset = background.length;
        await Promise.allSettled(pending);
      }
      return rendered;
    });
    if (maintenance.length) {
      ctx.waitUntil(
        runRequest(requestState(request, env, false), async () => {
          for (const callback of maintenance) await callback();
        }).catch((error) => console.error("Session maintenance failed", error)),
      );
    }
    if (!state.busy) return response;
  } catch (error) {
    if (!state.busy) throw error;
  }

  return new Response("Ouvrivo est occupé. Réessaie dans quelques secondes.", {
    status: 503,
    headers: { "Retry-After": "3" },
  });
}

export default { fetch: fetchRequest };
