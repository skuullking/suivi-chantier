import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import {
  changeQuoteShare,
  createQuote,
  decideQuote,
  getPublicQuote,
  getPublicQuotePdf,
  getQuote,
  getQuotePdf,
  getQuoteProof,
  issueQuote,
  listQuotes,
  reviseQuote,
  updateQuote,
} from "@/server/services/quotes";
import { GET as getClientRoute, POST as decideClientRoute } from "@/app/api/devis-partages/route";
import { GET as pdfClientRoute } from "@/app/api/devis-partages/pdf/route";
import { POST as createManagerRoute } from "@/app/api/devis/route";
import { getAuthContext, type AuthContext } from "@/server/auth/context";
import { addMember, createOrganization } from "./helpers";

vi.mock("@/server/auth/context", () => ({ getAuthContext: vi.fn() }));

async function fixtures() {
  const orgA = await createOrganization("Entreprise Ébénisterie");
  const orgB = await createOrganization("Autre entreprise");
  const makeClient = (organizationId: string, name: string) =>
    db.client.create({
      data: {
        organizationId,
        name,
        addresses: ["10 rue des Érables, 69000 Lyon"],
        emails: [],
        phones: [],
        tags: [],
      },
    });
  const a = await makeClient(orgA.organization.id, "Camille Noël");
  const a2 = await makeClient(orgA.organization.id, "Client du même tenant mais autre chantier");
  const b = await makeClient(orgB.organization.id, "Client autre tenant");
  const site = await db.site.create({
    data: {
      organizationId: orgA.organization.id,
      clientId: a.id,
      title: "Chantier A",
      code: "A-1",
      address: "Rue du Bois",
    },
  });
  const content = {
    title: "Isolation de la toiture",
    validityDays: 30,
    workAddress: "10 rue des Érables, 69000 Lyon",
    issuer: { siret: "12345678901234", address: "14 rue de la Scierie, Lyon" },
    paymentTerms: "Virement à réception du chantier.",
    lots: [
      {
        title: "Toiture",
        lines: [
          {
            description: "Isolation",
            unit: "m²",
            quantityMilli: 1250,
            unitPriceCents: 4000,
            vatRateBps: 550,
          },
          { description: "Velux", unit: "u", quantityMilli: 1000, unitPriceCents: 6000, vatRateBps: 2000 },
        ],
      },
    ],
  };
  return { orgA, orgB, a, a2, b, site, content, input: { clientId: a.id, siteId: site.id, content } };
}

const createAndIssue = async (fixture: Awaited<ReturnType<typeof fixtures>>) => {
  const draft = await createQuote(fixture.orgA.ownerCtx, fixture.input);
  return issueQuote(fixture.orgA.ownerCtx, draft.id, draft.lockVersion);
};

describe("devis en PostgreSQL", () => {
  it("isole les sociétés, contrôle le client et le chantier, bloque les ouvriers", async () => {
    const { orgA, orgB, a2, b, input, site } = await fixtures();
    const office = await addMember(orgA.organization.id, "OFFICE");
    const worker = await addMember(orgA.organization.id, "WORKER");
    const draft = await createQuote(office.ctx, input);
    expect(draft.status).toBe("DRAFT");
    await expect(getQuote(orgB.ownerCtx, draft.id)).rejects.toMatchObject({ status: 404 });
    await expect(getQuotePdf(orgB.ownerCtx, draft.id)).rejects.toMatchObject({ status: 404 });
    await expect(getQuoteProof(orgB.ownerCtx, draft.id)).rejects.toMatchObject({ status: 404 });
    await expect(listQuotes(worker.ctx)).rejects.toMatchObject({ status: 403 });
    await expect(createQuote(orgA.ownerCtx, { ...input, clientId: b.id })).rejects.toMatchObject({
      status: 404,
    });
    await expect(createQuote(orgA.ownerCtx, { ...input, clientId: a2.id })).rejects.toMatchObject({
      status: 404,
    });
    await expect(
      db.quote.create({
        data: { organizationId: orgA.organization.id, clientId: b.id, siteId: site.id },
      }),
    ).rejects.toThrow();
    expect((await listQuotes(orgB.ownerCtx)).items).toHaveLength(0);
  });

  it("numérote sans doublon sous concurrence et conserve des décomptes indépendants", async () => {
    const f = await fixtures();
    const d1 = await createQuote(f.orgA.ownerCtx, f.input);
    const d2 = await createQuote(f.orgA.ownerCtx, f.input);
    const d3 = await createQuote(f.orgB.ownerCtx, { clientId: f.b.id, content: f.content });
    const [first, second, other] = await Promise.all([
      issueQuote(f.orgA.ownerCtx, d1.id, d1.lockVersion),
      issueQuote(f.orgA.ownerCtx, d2.id, d2.lockVersion),
      issueQuote(f.orgB.ownerCtx, d3.id, d3.lockVersion),
    ]);
    expect([first.quote.number!.slice(-4), second.quote.number!.slice(-4)].sort()).toEqual(["0001", "0002"]);
    expect(other.quote.number!.slice(-4)).toBe("0001");
    expect(await db.quoteRevision.findFirst({ where: { shareTokenHash: first.shareToken } })).toBeNull();
    expect(first.quote).not.toHaveProperty("shareTokenHash");
  });

  it("refuse les contenus incomplets, les modifications périmées, et révoque une version remplacée", async () => {
    const f = await fixtures();
    const manager = f.orgA.ownerCtx;
    const draft = await createQuote(manager, { clientId: f.a.id, content: { title: "Vide" } });
    await expect(issueQuote(manager, draft.id, draft.lockVersion)).rejects.toMatchObject({ status: 422 });
    const saved = await updateQuote(manager, draft.id, { ...f.input, lockVersion: draft.lockVersion });
    await expect(
      updateQuote(manager, draft.id, { ...f.input, lockVersion: draft.lockVersion }),
    ).rejects.toMatchObject({ status: 409 });
    const issued = await issueQuote(manager, saved.id, saved.lockVersion);
    await expect(
      updateQuote(manager, saved.id, { ...f.input, lockVersion: issued.quote.lockVersion }),
    ).rejects.toMatchObject({ status: 409 });
    const revision = await reviseQuote(manager, saved.id, issued.quote.lockVersion);
    expect(revision.version).toBe(2);
    expect(revision.status).toBe("DRAFT");
    await expect(getPublicQuote(issued.shareToken)).rejects.toMatchObject({ status: 404 });
    const sentAgain = await issueQuote(manager, revision.id, revision.lockVersion);
    expect(sentAgain.quote.number).toBe(issued.quote.number);
    expect(sentAgain.quote.pdfSha256).not.toBe(issued.quote.pdfSha256);
    expect((await getQuotePdf(manager, revision.id, 1)).sha256).toBe(issued.quote.pdfSha256);
  });

  it("signe une fois le PDF exact, exige le consentement réduit, stocke et protège les preuves", async () => {
    const f = await fixtures();
    const { quote, shareToken } = await createAndIssue(f);
    const pdf = await getPublicQuotePdf(shareToken);
    expect(pdf.pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(createHash("sha256").update(pdf.pdf).digest("hex")).toBe(quote.pdfSha256);
    const base = { decision: "sign", accepted: true, signerName: "Camille Noël", pdfSha256: quote.pdfSha256 };
    await expect(decideQuote(shareToken, base, "192.0.2.4")).rejects.toMatchObject({ status: 422 });
    await expect(
      decideQuote(shareToken, { ...base, reducedVatAccepted: true, pdfSha256: "0".repeat(64) }, "192.0.2.4"),
    ).rejects.toMatchObject({ status: 409 });
    const signed = await Promise.allSettled([
      decideQuote(shareToken, { ...base, reducedVatAccepted: true }, "192.0.2.4"),
      decideQuote(shareToken, { ...base, reducedVatAccepted: true }, "192.0.2.4"),
    ]);
    expect(signed.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await db.quoteSignature.count()).toBe(1);
    const proof = await getQuoteProof(f.orgA.ownerCtx, quote.id);
    expect(proof).toMatchObject({
      signerName: "Camille Noël",
      signerIp: "192.0.2.4",
      pdfSha256: pdf.sha256,
      version: 1,
      schema: "simple-electronic-signature/v1",
    });
    expect(proof.consentText).toContain("taux réduits");
    const shared = await getPublicQuote(shareToken);
    expect(shared.status).toBe("SIGNED");
    expect(shared).not.toHaveProperty("signerIp");
    expect(shared).not.toHaveProperty("clientId");
    expect((await getQuotePdf(f.orgA.ownerCtx, quote.id)).pdf).toEqual(pdf.pdf);
    const latest = await getQuote(f.orgA.ownerCtx, quote.id);
    await expect(reviseQuote(f.orgA.ownerCtx, quote.id, latest.lockVersion)).rejects.toMatchObject({
      status: 409,
    });
    await expect(
      db.quoteRevision.update({
        where: { quoteId_version: { quoteId: quote.id, version: 1 } },
        data: { content: { modified: true } },
      }),
    ).rejects.toThrow();
    await expect(
      db.quoteSignature.update({
        where: { quoteId_version: { quoteId: quote.id, version: 1 } },
        data: { signerName: "Autre" },
      }),
    ).rejects.toThrow();
  });

  it("contrôle rotation, refus, expiration, anonymisation et droits de téléchargement", async () => {
    const f = await fixtures();
    const { quote, shareToken } = await createAndIssue(f);
    const rotated = await changeQuoteShare(f.orgA.ownerCtx, quote.id, quote.lockVersion, true);
    await expect(getPublicQuote(shareToken)).rejects.toMatchObject({ status: 404 });
    const decision = await decideQuote(
      rotated.shareToken!,
      { decision: "refuse", pdfSha256: quote.pdfSha256 },
      null,
    );
    expect(decision.status).toBe("REFUSED");
    await expect(
      decideQuote(rotated.shareToken!, { decision: "refuse", pdfSha256: quote.pdfSha256 }, null),
    ).rejects.toMatchObject({ status: 409 });
    const d = await createQuote(f.orgA.ownerCtx, { ...f.input, content: { ...f.content, validityDays: 1 } });
    const sent = await issueQuote(f.orgA.ownerCtx, d.id, d.lockVersion);
    const DateInTwoDays = new Date(Date.now() + 2 * 86_400_000);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(DateInTwoDays);
      expect((await getQuote(f.orgA.ownerCtx, sent.quote.id)).status).toBe("EXPIRED");
      await expect(getPublicQuote(sent.shareToken)).rejects.toMatchObject({ status: 404 });
    } finally {
      vi.useRealTimers();
    }
    await db.client.update({ where: { id: f.a.id }, data: { anonymizedAt: new Date() } });
    await expect(getPublicQuotePdf(rotated.shareToken!)).rejects.toMatchObject({ status: 404 });
  });

  it("teste les routes HTTP (origin, rôle, Bearer, JSON, PDF et décision)", async () => {
    const f = await fixtures();
    const manager = f.orgA.ownerCtx;
    vi.mocked(getAuthContext).mockResolvedValue(null);
    const makePost = (origin: string, body: unknown) =>
      new Request("https://ouvrivo.test/api/devis", {
        method: "POST",
        headers: { origin, host: "ouvrivo.test", "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    expect((await createManagerRoute(makePost("https://ouvrivo.test", f.input))).status).toBe(401);
    vi.mocked(getAuthContext).mockResolvedValue({ ...manager, role: "OWNER" } as AuthContext);
    expect((await createManagerRoute(makePost("https://intrus.test", f.input))).status).toBe(403);
    const response = await createManagerRoute(makePost("https://ouvrivo.test", f.input));
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toContain("no-store");
    const draft = await response.json();
    const issued = await issueQuote(manager, draft.id, draft.lockVersion);
    const publicLink = "https://ouvrivo.test/api/devis-partages";
    const headers = {
      authorization: "Bearer " + issued.shareToken,
      "x-forwarded-for": "192.0.2.4",
      "content-type": "application/json",
    };
    expect((await getClientRoute(new Request(publicLink + "?token=" + issued.shareToken))).status).toBe(404);
    const publicResponse = await getClientRoute(new Request(publicLink, { headers }));
    expect(publicResponse.status).toBe(200);
    expect(publicResponse.headers.get("referrer-policy")).toBe("no-referrer");
    const pdfResponse = await pdfClientRoute(new Request(publicLink + "/pdf", { headers }));
    expect(pdfResponse.headers.get("content-type")).toBe("application/pdf");
    expect(pdfResponse.headers.get("x-document-sha256")).toBe(issued.quote.pdfSha256);
    const decided = await decideClientRoute(
      new Request(publicLink, {
        method: "POST",
        headers,
        body: JSON.stringify({
          decision: "sign",
          signerName: "Camille Noël",
          accepted: true,
          reducedVatAccepted: true,
          pdfSha256: issued.quote.pdfSha256,
        }),
      }),
    );
    expect(decided.status).toBe(200);
    expect(await decided.json()).toMatchObject({ status: "SIGNED" });
  });
});
