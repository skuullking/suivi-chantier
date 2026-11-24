import { Readable } from "node:stream";
import { sitesRequest } from "@/server/sites-runtime";
import { assertSafeKey, type StorageProvider } from "./types";

export class SitesStorageProvider implements StorageProvider {
  readonly name = "sites-r2";

  private get bucket() {
    const request = sitesRequest();
    if (!request) throw new Error("Stockage Sites hors requête.");
    return request.bucket;
  }

  async put(key: string, body: Buffer, contentType: string) {
    assertSafeKey(key);
    await this.bucket.put(key, body, { httpMetadata: { contentType } });
  }

  async get(key: string) {
    assertSafeKey(key);
    const object = await this.bucket.get(key);
    if (!object) throw new Error("Fichier introuvable.");
    return Buffer.from(await object.arrayBuffer());
  }

  async getStream(key: string) {
    assertSafeKey(key);
    const object = await this.bucket.get(key);
    if (!object) throw new Error("Fichier introuvable.");
    return {
      stream: Readable.fromWeb(object.body as Parameters<typeof Readable.fromWeb>[0]),
      size: object.size,
      contentType: object.httpMetadata?.contentType,
    };
  }

  async exists(key: string) {
    assertSafeKey(key);
    return (await this.bucket.head(key)) !== null;
  }

  async delete(key: string) {
    assertSafeKey(key);
    await this.bucket.delete(key);
  }

  async deletePrefix(prefix: string) {
    assertSafeKey(prefix);
    for await (const key of this.listKeys(prefix)) await this.bucket.delete(key);
  }

  async *listKeys(prefix?: string) {
    if (prefix) assertSafeKey(prefix);
    let cursor: string | undefined;
    do {
      const page = await this.bucket.list({ prefix, cursor });
      for (const object of page.objects) {
        if (!object.key.startsWith("_internal/")) yield object.key;
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
  }

  async healthcheck() {
    await this.bucket.list({ limit: 1 });
  }
}
