import { createHash } from "node:crypto";
import type { Readable } from "node:stream";
import { inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { db } from "@/server/db";
import {
  anonymizeClient,
  deleteClientCompletely,
  exportClient,
  exportOrganization,
} from "@/server/services/gdpr";
import { getPublicQuote } from "@/server/services/quotes";
import { hashToken } from "@/server/auth/tokens";
import { createOrganization } from "./helpers";

// Read this small fixture ZIP without an external binary; offsets and sizes come from the central directory.
async function readZip(stream: Readable) {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  const bytes = Buffer.concat(chunks);
  const end = bytes.length - 22;
  expect(bytes.readUInt32LE(end)).toBe(0x06054b50);
  const count = bytes.readUInt16LE(end + 10);
  let cursor = bytes.readUInt32LE(end + 16);
  const entries = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    expect(bytes.readUInt32LE(cursor)).toBe(0x02014b50);
    const method = bytes.readUInt16LE(cursor + 10);
    const size = bytes.readUInt32LE(cursor + 20);
    const nameSize = bytes.readUInt16LE(cursor + 28);
    const extraSize = bytes.readUInt16LE(cursor + 30);
    const commentSize = bytes.readUInt16LE(cursor + 32);
    const local = bytes.readUInt32LE(cursor + 42);
    const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    const compressed = bytes.subarray(start, start + size);
    const name = bytes.toString("utf8", cursor + 46, cursor + 46 + nameSize);
    entries.set(name, method === 8 ? inflateRawSync(compressed) : compressed);
    cursor += 46 + nameSize + extraSize + commentSize;
  }
  return entries;
}

const pdf = Buffer.from("%PDF-1.4\n%%EOF\n");
const pdfSha256 = createHash("sha256").update(pdf).digest("hex");
const signerIp = "203.0.113.12";

let nextQuoteNumber = 0;

async function signedQuote(organizationId: string, label: string, token: string) {
  const client = await db.client.create({
    data: { organizationId, name: label, emails: [], phones: [], addresses: [], tags: [] },
  });
  const quote = await db.quote.create({
    data: {
      organizationId,
      clientId: client.id,
      number: `DEV-2026-${String(++nextQuoteNumber).padStart(4, "0")}`,
      status: "SIGNED",
      revisions: {
        create: {
          version: 1,
          content: { schemaVersion: 1, content: { title: label } },
          parties: { issuer: { name: "Entreprise" }, client: { name: label } },
          sentAt: new Date("2026-01-01"),
          expiresAt: new Date("2099-01-01"),
          pdf,
          pdfSha256,
          shareTokenHash: hashToken(token),
          signature: {
            create: {
              signedAt: new Date("2026-01-02"),
              signerName: label,
              signerIp,
              consentText: "Bon pour accord",
              pdfSha256,
            },
          },
        },
      },
    },
  });
  return { client, quote, zipPath: `devis/${quote.id}/version-1.pdf` };
}

describe("Devis dans les opérations RGPD", () => {
  it("inclut les PDF et les preuves autorisées, sans jeton ni fuite inter-entreprises ou inter-clients", async () => {
    const one = await createOrganization("Entreprise Un");
    const two = await createOrganization("Entreprise Deux");
    const own = await signedQuote(one.organization.id, "Dupont", "d".repeat(43));
    const otherClient = await signedQuote(one.organization.id, "Durand", "r".repeat(43));
    const otherOrg = await signedQuote(two.organization.id, "Morel", "m".repeat(43));
    const orgZip = await readZip((await exportOrganization(one.ownerCtx)).stream);
    const orgJson = orgZip.get("donnees.json")!.toString("utf8");
    expect(orgZip.get(own.zipPath)).toEqual(pdf);
    expect(orgZip.get(otherClient.zipPath)).toEqual(pdf);
    expect(orgZip.has(otherOrg.zipPath)).toBe(false);
    expect(orgJson).toContain(signerIp);
    expect(orgJson).not.toContain("Morel");
    expect(orgJson).not.toContain(hashToken("d".repeat(43)));
    expect(orgJson).not.toContain("shareTokenHash");

    const clientZip = await readZip((await exportClient(one.ownerCtx, own.client.id)).stream);
    const clientJson = clientZip.get("client.json")!.toString("utf8");
    expect(clientZip.get(own.zipPath)).toEqual(pdf);
    expect(clientZip.has(otherClient.zipPath)).toBe(false);
    expect(clientZip.has(otherOrg.zipPath)).toBe(false);
    expect(clientJson).toContain(pdfSha256);
    expect(clientJson).toContain("Bon pour accord");
    expect(clientJson).not.toContain(signerIp);
    expect(clientJson).not.toContain("signerIp");
    expect(clientJson).not.toContain("Durand");
  });

  it("révoque le partage sans altérer la preuve, puis efface avec la suppression complète", async () => {
    const { organization, ownerCtx } = await createOrganization();
    const token = "d".repeat(43);
    const { client, quote } = await signedQuote(organization.id, "Dupont", token);
    expect(await getPublicQuote(token)).toMatchObject({ status: "SIGNED", pdfSha256 });
    await anonymizeClient(ownerCtx, client.id);
    const revision = await db.quoteRevision.findFirstOrThrow({
      where: { quoteId: quote.id },
      include: { signature: true },
    });
    expect(revision.shareRevokedAt).toBeInstanceOf(Date);
    expect(revision.signature?.pdfSha256).toBe(pdfSha256);
    expect(revision.pdf && Buffer.from(revision.pdf)).toEqual(pdf);
    expect((await db.quote.findUniqueOrThrow({ where: { id: quote.id } })).lockVersion).toBe(
      quote.lockVersion + 1,
    );
    await expect(getPublicQuote(token)).rejects.toThrow();
    await deleteClientCompletely(ownerCtx, client.id, "SUPPRIMER");
    expect(await db.quote.count({ where: { id: quote.id } })).toBe(0);
    expect(await db.quoteSignature.count({ where: { quoteId: quote.id } })).toBe(0);
  });
});
