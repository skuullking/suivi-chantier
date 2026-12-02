import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaPGlite } from "pglite-prisma-adapter";
import { PrismaClient } from "@/generated/prisma/client";
import { sitesRequest } from "@/server/sites-runtime";

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };
let localPrisma: PrismaClient | undefined;

function getClient() {
  const request = sitesRequest();
  if (request) {
    return (request.prisma ??= new PrismaClient({
      adapter: {
        provider: "postgres",
        adapterName: "chantierlink-sites",
        async connect() {
          return new PrismaPGlite(await request.database()).connect();
        },
      },
    }));
  }

  const connectionString =
    process.env.DATABASE_URL ?? "postgresql://chantierlink:chantierlink@localhost:5433/chantierlink";
  const client = (localPrisma ??=
    globalForPrisma.prisma ??
    new PrismaClient({
      adapter: new PrismaPg({ connectionString }),
    }));
  if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = client;
  return client;
}

export const db = new Proxy({} as PrismaClient, {
  get(_target, property) {
    const client = getClient();
    const value = Reflect.get(client, property);
    return typeof value === "function" ? value.bind(client) : value;
  },
});

export type Db = typeof db;
export type Tx = Parameters<Parameters<Db["$transaction"]>[0]>[0];
