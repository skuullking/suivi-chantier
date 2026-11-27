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
    return () => { target[method] = original; };
  };
  for (const method of ["query", "exec"]) {
    watch(engine, method, () => {
      const state = storage.getStore();
      if (state?.engine === engine) state.changed = true;
    });
  }

  const transaction = engine.transaction;
  engine.transaction = async function (run, ...args) {
    let changed = false;
    const result = await transaction.call(this, async (tx) => {
      const recordChange = () => { changed = true; };
      const restoreQuery = watch(tx, "query", recordChange);
      const restoreExec = watch(tx, "exec", recordChange);
      try {
        return await run(tx);
      } finally {
        restoreQuery();
        restoreExec();
      }
    }, ...args);
    const state = storage.getStore();
    if (changed && state?.engine === engine) state.changed = true;
    return result;
  };
}

async function openDatabase(state, assets, request) {
  const { bucket } = state;
  const deadline = Date.now() + 30_000;
  state.inLane = await enterDatabaseLane(deadline, request.signal);
  if (state.inLane) state.lease = await acquireLease(bucket, deadline, request.signal);
  if (!state.lease) {
    state.busy = true;
    throw new Error("ChantierLink database is busy");
  }

  const cached = idleDatabase;
  const snapshot = cached
    ? await bucket.get(snapshotKey, { onlyIf: { etagDoesNotMatch: cached.etag } })
    : await bucket.get(snapshotKey);
  idleDatabase = undefined;

  if (cached && snapshot?.etag === cached.etag && !("body" in snapshot)) {
    state.engine = cached.engine;
    state.snapshotEtag = cached.etag;
    state.ready = true;
    return state.engine;
  }

  await cached?.engine.close();
  const engine = await PGlite.create({
    wasmModule,
    fsBundle: await getCatalog(assets, request),
    initialMemory: 16 * 1024 * 1024,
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
  trackChanges(engine);
  state.ready = true;
  return engine;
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

  const background = [];
  const state = {
    bucket,
    database() {
      if (state.finished) throw new Error("ChantierLink request has ended");
      return (state.databasePromise ??= openDatabase(state, env.ASSETS, request));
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

    if (state.busy) {
      return new Response("ChantierLink est occupé. Réessaie dans quelques secondes.", {
        status: 503,
        headers: { "Retry-After": "3" },
      });
    }

    if (state.changed) {
      const stillHeld = await bucket.head(leaseKey);
      if (stillHeld?.etag !== state.lease.etag || Number(stillHeld.customMetadata?.expires) <= Date.now()) {
        throw new Error("Database lease expired before saving");
      }
      const onlyIf = state.snapshotEtag ? { etagMatches: state.snapshotEtag } : initialLease;
      const snapshot = await state.engine.dumpDataDir("gzip");
      const updated = await bucket.put(snapshotKey, await snapshot.arrayBuffer(), { onlyIf });
      if (!updated) throw new Error("Database snapshot changed before saving");
      state.snapshotEtag = updated.etag;
    }
    if (state.ready && state.snapshotEtag && Date.now() < state.lease.expires) {
      idleDatabase = { engine: state.engine, etag: state.snapshotEtag };
      state.engine = undefined;
    }
    return response;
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

export default { fetch: fetchRequest };
