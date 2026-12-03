import type { AsyncLocalStorage } from "node:async_hooks";
import type { PGlite } from "@electric-sql/pglite";
import type { PrismaClient } from "@/generated/prisma/client";

export interface SitesObject {
  key: string;
  body: ReadableStream<Uint8Array<ArrayBuffer>>;
  size: number;
  httpMetadata?: { contentType?: string };
  arrayBuffer(): Promise<ArrayBuffer>;
}

interface SitesBucket {
  put(
    key: string,
    body: ArrayBufferView,
    options: { httpMetadata: { contentType: string } },
  ): Promise<unknown>;
  get(key: string): Promise<SitesObject | null>;
  head(key: string): Promise<unknown>;
  delete(key: string | string[]): Promise<void>;
  list(options: { prefix?: string; cursor?: string; limit?: number }): Promise<{
    objects: Array<Pick<SitesObject, "key">>;
    truncated: boolean;
    cursor?: string;
  }>;
}

interface SitesRequest {
  bucket: SitesBucket;
  database(): Promise<PGlite>;
  deferWrite?: (callback: () => Promise<unknown>) => void;
  prisma?: PrismaClient;
}

export function sitesRequest(): SitesRequest | undefined {
  const key = Symbol.for("chantierlink.sites.request");
  const runtime = (globalThis as Record<symbol, AsyncLocalStorage<SitesRequest> | undefined>)[key];
  return runtime?.getStore();
}
