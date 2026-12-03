import { isIP } from "node:net";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import type { QuoteStatus } from "@/generated/prisma/enums";
import {
  quoteContentSchema,
  quoteDecisionSchema,
  quoteDraftSchema,
  quoteUpdateSchema,
  type QuoteContent,
} from "@/lib/validation/quotes";
import { storage } from "@/server/adapters/storage";
import type { ServiceContext } from "@/server/auth/context";
import { generateToken, hashToken, safeEqual, sha256Hex } from "@/server/auth/tokens";
import { db, type Tx } from "@/server/db";
import { renderQuotePdf, validateQuotePdfText, type QuoteParties } from "@/server/domain/quote-pdf";
import {
  QUOTE_CONSENT_TEXT,
  quoteConsentText,
  quoteTotals,
  reducedVatNotice,
} from "@/server/domain/quote-totals";
import { AppError, ForbiddenError, NotFoundError, ValidationError } from "@/server/errors";
import { audit } from "./audit";
import { assertSubscriptionUsable } from "./billing";

const storedSchema = z.strictObject({ schemaVersion: z.literal(1), content: quoteContentSchema });
const details = {
  quoteId: true,
  version: true,
  content: true,
  parties: true,
  sentAt: true,
  expiresAt: true,
  refusedAt: true,
  pdfSha256: true,
  shareRevokedAt: true,
  signature: { select: { signerName: true, signedAt: true } },
} satisfies Prisma.QuoteRevisionSelect;
type Revision = Prisma.QuoteRevisionGetPayload<{ select: typeof details }>;
type Quote = Prisma.QuoteGetPayload<Record<string, never>>;
const gone = () => new NotFoundError("Ce devis ou son lien n’est plus disponible.");
const stale = () =>
  new AppError("Ce devis a changé. Rechargez-le avant de continuer.", "QUOTE_CONFLICT", 409);
const immutable = () => new AppError("Cette version du devis n’est plus modifiable.", "QUOTE_IMMUTABLE", 409);
const mode = "simple-electronic-signature/v1";

function parse<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const validated = schema.safeParse(input);
  if (!validated.success) {
    const errors: Record<string, string[]> = {};
    for (const issue of validated.error.issues) (errors[issue.path.join(".")] ??= []).push(issue.message);
    throw new ValidationError("Certaines informations du devis sont invalides.", errors);
  }
  return validated.data;
}

const store = (content: QuoteContent) => ({ schemaVersion: 1 as const, content });
const read = (stored: Prisma.JsonValue) => storedSchema.parse(stored).content;

function manager(ctx: ServiceContext) {
  if (
    !["OWNER", "OFFICE"].includes(ctx.actor.role) ||
    ctx.actor.organizationId !== ctx.organizationId ||
    ctx.actor.userId !== ctx.userId
  )
    throw new ForbiddenError();
}

async function scoped(ctx: ServiceContext, id: string, tx: Tx = db) {
  manager(ctx);
  const quote = await tx.quote.findFirst({ where: { id, organizationId: ctx.organizationId } });
  if (!quote) throw gone();
  return quote;
}

async function revisionFor(quote: Quote, tx: Tx = db, version = quote.currentVersion) {
  const revision = await tx.quoteRevision.findUnique({
    where: { quoteId_version: { quoteId: quote.id, version } },
    select: details,
  });
  if (!revision) throw gone();
  return revision;
}

function statusOf(quote: Quote, revision: Revision, now = new Date()): QuoteStatus {
  if (revision.signature) return "SIGNED";
  if (revision.refusedAt) return "REFUSED";
  if (revision.sentAt && revision.expiresAt && revision.expiresAt <= now) return "EXPIRED";
  if (revision.sentAt) return "SENT";
  return quote.status === "DRAFT" || revision.version < quote.currentVersion ? "DRAFT" : quote.status;
}

function toDetail(quote: Quote, revision: Revision) {
  const content = read(revision.content);
  return {
    id: quote.id,
    clientId: quote.clientId,
    siteId: quote.siteId,
    number: quote.number,
    lockVersion: quote.lockVersion,
    currentVersion: quote.currentVersion,
    version: revision.version,
    status: statusOf(quote, revision),
    content,
    totals: quoteTotals(content),
    parties: revision.parties,
    sentAt: revision.sentAt,
    expiresAt: revision.expiresAt,
    refusedAt: revision.refusedAt,
    pdfSha256: revision.pdfSha256,
    signature: revision.signature,
    shareRevokedAt: revision.shareRevokedAt,
    createdAt: quote.createdAt,
    updatedAt: quote.updatedAt,
  };
}

async function references(
  organizationId: string,
  clientId: string,
  siteId: string | null | undefined,
  tx: Tx = db,
) {
  const client = await tx.client.findFirst({
    where: { id: clientId, organizationId, anonymizedAt: null, archivedAt: null },
    select: { id: true, name: true, companyName: true, addresses: true },
  });
  if (!client) throw new NotFoundError("Client introuvable.");
  const site = siteId
    ? await tx.site.findFirst({
        where: { id: siteId, organizationId, clientId },
        select: { id: true, address: true, city: true, postalCode: true },
      })
    : null;
  if (siteId && !site) throw new NotFoundError("Chantier introuvable pour ce client.");
  return { client, site };
}

async function claim(
  tx: Tx,
  quote: Quote,
  lockVersion: number,
  patch: Prisma.QuoteUpdateManyMutationInput = {},
) {
  if (lockVersion !== quote.lockVersion) throw stale();
  const claimed = await tx.quote.updateMany({
    where: {
      id: quote.id,
      organizationId: quote.organizationId,
      lockVersion,
      currentVersion: quote.currentVersion,
    },
    data: { ...patch, lockVersion: { increment: 1 } },
  });
  if (claimed.count !== 1) throw stale();
}

export async function listQuotes(ctx: ServiceContext, page = 1) {
  manager(ctx);
  const quotes = await db.quote.findMany({
    where: { organizationId: ctx.organizationId },
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    take: 51,
    skip: (page - 1) * 50,
    include: { revisions: { orderBy: { version: "desc" }, take: 1, select: details } },
  });
  return {
    page,
    hasMore: quotes.length > 50,
    items: quotes.slice(0, 50).map((quote) => {
      const latest = quote.revisions[0]!;
      const content = read(latest.content);
      return {
        id: quote.id,
        number: quote.number,
        clientId: quote.clientId,
        siteId: quote.siteId,
        version: latest.version,
        status: statusOf(quote, latest),
        title: content.title,
        grossCents: quoteTotals(content).grossCents,
        expiresAt: latest.expiresAt,
        updatedAt: quote.updatedAt,
      };
    }),
  };
}

export async function getQuote(ctx: ServiceContext, id: string, version?: number) {
  const quote = await scoped(ctx, id);
  const [revision, history] = await Promise.all([
    revisionFor(quote, db, version),
    db.quoteRevision.findMany({
      where: { quoteId: id },
      orderBy: { version: "desc" },
      select: {
        version: true,
        sentAt: true,
        expiresAt: true,
        refusedAt: true,
        pdfSha256: true,
        signature: { select: { signedAt: true } },
      },
    }),
  ]);
  return { ...toDetail(quote, revision), history };
}

export async function createQuote(ctx: ServiceContext, rawInput: unknown) {
  manager(ctx);
  await assertSubscriptionUsable(ctx.organizationId);
  const input = parse(quoteDraftSchema, rawInput);
  return db.$transaction(async (tx) => {
    await references(ctx.organizationId, input.clientId, input.siteId, tx);
    const quote = await tx.quote.create({
      data: {
        clientId: input.clientId,
        siteId: input.siteId ?? null,
        organizationId: ctx.organizationId,
        revisions: { create: { version: 1, content: store(input.content) } },
      },
    });
    await audit(
      {
        organizationId: ctx.organizationId,
        actorId: ctx.userId,
        action: "quote.create",
        entityType: "quote",
        entityId: quote.id,
        ip: ctx.ip,
      },
      tx,
    );
    return toDetail(quote, await revisionFor(quote, tx));
  });
}

export async function updateQuote(ctx: ServiceContext, id: string, rawInput: unknown) {
  manager(ctx);
  const input = parse(quoteUpdateSchema, rawInput);
  const quote = await scoped(ctx, id);
  if (quote.status !== "DRAFT") throw immutable();
  // A numbered quote must keep its recipient across revisions.
  if (quote.number && quote.clientId !== input.clientId)
    throw new ValidationError("Créez un nouveau devis pour un autre client.");
  await assertSubscriptionUsable(ctx.organizationId);
  return db.$transaction(async (tx) => {
    await references(ctx.organizationId, input.clientId, input.siteId, tx);
    await claim(tx, quote, input.lockVersion);
    const updated = await tx.quote.update({
      where: { id },
      data: { clientId: input.clientId, siteId: input.siteId ?? null },
    });
    const revision = await tx.quoteRevision.update({
      where: { quoteId_version: { quoteId: id, version: quote.currentVersion } },
      data: { content: store(input.content) },
      select: details,
    });
    return toDetail(updated, revision);
  });
}

export async function reviseQuote(ctx: ServiceContext, id: string, lockVersion: number) {
  const quote = await scoped(ctx, id);
  if (quote.status === "SIGNED" || quote.status === "DRAFT") throw immutable();
  await assertSubscriptionUsable(ctx.organizationId);
  return db.$transaction(async (tx) => {
    const old = await revisionFor(quote, tx);
    await references(ctx.organizationId, quote.clientId, quote.siteId, tx);
    await claim(tx, quote, lockVersion, { status: "DRAFT", currentVersion: { increment: 1 } });
    await tx.quoteRevision.update({
      where: { quoteId_version: { quoteId: id, version: quote.currentVersion } },
      data: { shareRevokedAt: new Date() },
    });
    const updated = await scoped(ctx, id, tx);
    const revision = await tx.quoteRevision.create({
      data: { quoteId: id, version: updated.currentVersion, content: old.content as Prisma.InputJsonValue },
      select: details,
    });
    await audit(
      {
        organizationId: ctx.organizationId,
        actorId: ctx.userId,
        action: "quote.revise",
        entityType: "quote",
        entityId: id,
        after: { version: updated.currentVersion },
        ip: ctx.ip,
      },
      tx,
    );
    return toDetail(updated, revision);
  });
}

async function resolveParties(quote: Quote, content: QuoteContent, tx: Tx = db) {
  const [org, { client, site }] = await Promise.all([
    tx.organization.findUniqueOrThrow({
      where: { id: quote.organizationId },
      select: { name: true, address: true, phone: true, email: true, timezone: true, logoKey: true },
    }),
    references(quote.organizationId, quote.clientId, quote.siteId, tx),
  ]);
  const siteAddress = site
    ? [site.address, [site.postalCode, site.city].filter(Boolean).join(" ")].filter(Boolean).join(", ")
    : "";
  let timeZone = org.timezone;
  try {
    new Intl.DateTimeFormat("fr-FR", { timeZone });
  } catch {
    // Older organization profiles did not validate the IANA identifier.
    timeZone = "Europe/Paris";
  }
  const parties: QuoteParties = {
    issuer: {
      name: content.issuer.legalName ?? org.name,
      address: content.issuer.address || org.address || "",
      phone: org.phone,
      email: org.email,
    },
    client: { name: client.name, companyName: client.companyName, address: client.addresses[0] ?? "" },
    workAddress: content.workAddress || siteAddress,
    timeZone,
  };
  if (!validateQuotePdfText(content, parties)) {
    throw new ValidationError(
      "Le devis contient des caractères non pris en charge dans le PDF. Vérifiez le texte avant de l’envoyer.",
    );
  }
  return { parties, logoKey: org.logoKey };
}

async function logoFor(key: string | null) {
  if (!key) return null;
  try {
    const logo = await storage().get(key);
    return logo.length <= 1_000_000 ? logo : null;
  } catch {
    return null;
  }
}

function assertReady(content: QuoteContent, parties: QuoteParties) {
  const included = content.lots
    .flatMap(({ lines }) => lines)
    .filter(({ kind }) => kind !== "OPTION_EXCLUDED");
  const errors: Record<string, string[]> = {};
  if (!included.length) errors["content.lots"] = ["Ajoutez au moins une ligne incluse."];
  if (!parties.issuer.address.trim())
    errors["content.issuer.address"] = ["Indiquez l’adresse de l’entreprise."];
  if (!parties.client.address.trim()) errors["clientId"] = ["Renseignez l’adresse sur la fiche du client."];
  if (!parties.workAddress.trim()) errors["content.workAddress"] = ["Renseignez l’adresse des travaux."];
  if (!content.issuer.siret) errors["content.issuer.siret"] = ["Indiquez le SIRET de l’entreprise."];
  if (!content.paymentTerms) errors["content.paymentTerms"] = ["Précisez les conditions de paiement."];
  if (included.some(({ vatRateBps }) => vatRateBps === 0) && !content.zeroVatReason) {
    errors["content.zeroVatReason"] = ["Indiquez le motif de la TVA à 0 %."];
  }
  if (Object.keys(errors).length)
    throw new ValidationError("Complétez le devis avant de préparer le lien.", errors);
}

export async function issueQuote(ctx: ServiceContext, id: string, lockVersion: number) {
  const quote = await scoped(ctx, id);
  if (quote.status !== "DRAFT") throw immutable();
  if (quote.lockVersion !== lockVersion) throw stale();
  await assertSubscriptionUsable(ctx.organizationId);
  const prior = await revisionFor(quote);
  const content = read(prior.content);
  const { parties, logoKey } = await resolveParties(quote, content);
  assertReady(content, parties);
  const logo = await logoFor(logoKey);
  const shareToken = generateToken();
  return db.$transaction(
    async (tx) => {
      await claim(tx, quote, lockVersion, { status: "SENT" });
      // Re-check the client after acquiring the quote lock to avoid sharing after anonymization.
      await references(quote.organizationId, quote.clientId, quote.siteId, tx);
      const sentAt = new Date();
      const expiresAt = new Date(sentAt.getTime() + content.validityDays * 86_400_000);
      const year = Number(
        new Intl.DateTimeFormat("en", { year: "numeric", timeZone: parties.timeZone }).format(sentAt),
      );
      let number = quote.number;
      if (!number) {
        const sequence = await tx.quoteCounter.upsert({
          where: { organizationId_year: { organizationId: quote.organizationId, year } },
          create: { organizationId: quote.organizationId, year, lastNumber: 1 },
          update: { lastNumber: { increment: 1 } },
        });
        number = "DEV-" + year + "-" + String(sequence.lastNumber).padStart(4, "0");
      }
      const pdf = await renderQuotePdf({
        content,
        parties,
        version: prior.version,
        quoteNumber: number,
        sentAt,
        expiresAt,
        logo,
      });
      const pdfSha256 = sha256Hex(pdf);
      const revision = await tx.quoteRevision.update({
        where: { quoteId_version: { quoteId: id, version: prior.version } },
        data: {
          parties,
          sentAt,
          expiresAt,
          pdf: new Uint8Array(pdf),
          pdfSha256,
          shareTokenHash: hashToken(shareToken),
        },
        select: details,
      });
      const updated = await tx.quote.update({ where: { id }, data: { number } });
      await audit(
        {
          organizationId: ctx.organizationId,
          actorId: ctx.userId,
          action: "quote.issue",
          entityType: "quote",
          entityId: id,
          after: { number, version: prior.version, pdfSha256 },
          ip: ctx.ip,
        },
        tx,
      );
      return { quote: toDetail(updated, revision), shareToken };
    },
    { timeout: 20_000 },
  );
}

export async function changeQuoteShare(
  ctx: ServiceContext,
  id: string,
  lockVersion: number,
  rotation: boolean,
) {
  const quote = await scoped(ctx, id);
  const revision = await revisionFor(quote);
  if (!["SENT", "SIGNED", "REFUSED"].includes(statusOf(quote, revision))) throw gone();
  if (rotation && (!revision.expiresAt || revision.expiresAt <= new Date())) throw gone();
  const shareToken = rotation ? generateToken() : null;
  return db.$transaction(async (tx) => {
    await claim(tx, quote, lockVersion);
    if (rotation) await references(quote.organizationId, quote.clientId, null, tx);
    const updated = await tx.quoteRevision.update({
      where: { quoteId_version: { quoteId: id, version: quote.currentVersion } },
      data: {
        shareTokenHash: shareToken ? hashToken(shareToken) : null,
        shareRevokedAt: shareToken ? null : new Date(),
      },
      select: details,
    });
    await audit(
      {
        organizationId: ctx.organizationId,
        actorId: ctx.userId,
        action: rotation ? "quote.share.rotate" : "quote.share.revoke",
        entityType: "quote",
        entityId: id,
        after: { version: revision.version },
        ip: ctx.ip,
      },
      tx,
    );
    return { quote: toDetail(await scoped(ctx, id, tx), updated), shareToken };
  });
}

async function publicRevision(token: string) {
  if (!/^[a-zA-Z0-9_-]{43}$/u.test(token)) throw gone();
  const tokenHash = hashToken(token);
  const revision = await db.quoteRevision.findUnique({
    where: { shareTokenHash: tokenHash },
    select: { ...details, quote: true },
  });
  const now = new Date();
  if (
    !revision ||
    revision.shareRevokedAt ||
    !revision.sentAt ||
    !revision.expiresAt ||
    revision.expiresAt <= now ||
    revision.quote.currentVersion !== revision.version ||
    !["SENT", "SIGNED", "REFUSED"].includes(revision.quote.status)
  )
    throw gone();
  const active = await db.client.findFirst({
    where: { id: revision.quote.clientId, organizationId: revision.quote.organizationId, anonymizedAt: null },
    select: { id: true },
  });
  if (!active) throw gone();
  return { quote: revision.quote, revision, tokenHash };
}

export async function getPublicQuote(token: string) {
  const { quote, revision } = await publicRevision(token);
  const content = read(revision.content);
  return {
    number: quote.number,
    version: revision.version,
    status: statusOf(quote, revision),
    content,
    totals: quoteTotals(content),
    parties: revision.parties,
    sentAt: revision.sentAt,
    expiresAt: revision.expiresAt,
    pdfSha256: revision.pdfSha256,
    signerName: revision.signature?.signerName ?? null,
    signedAt: revision.signature?.signedAt ?? null,
    consentText: QUOTE_CONSENT_TEXT,
    reducedVatNotice: reducedVatNotice(content),
  };
}

export async function getQuotePdf(ctx: ServiceContext, id: string, version?: number) {
  const quote = await scoped(ctx, id);
  const revision = await revisionFor(quote, db, version);
  if (revision.sentAt) return exactPdf(quote, revision);
  const content = read(revision.content);
  const { parties, logoKey } = await resolveParties(quote, content);
  const pdf = await renderQuotePdf({
    content,
    parties,
    version: revision.version,
    quoteNumber: null,
    logo: await logoFor(logoKey),
  });
  return { pdf, filename: "devis-brouillon.pdf", sha256: sha256Hex(pdf) };
}

async function exactPdf(quote: Quote, revision: Revision) {
  const bytes = await db.quoteRevision.findUnique({
    where: { quoteId_version: { quoteId: quote.id, version: revision.version } },
    select: { pdf: true },
  });
  if (!bytes?.pdf || !revision.pdfSha256) throw gone();
  const pdf = Buffer.from(bytes.pdf);
  if (!safeEqual(sha256Hex(pdf), revision.pdfSha256))
    throw new AppError("L’empreinte du devis ne correspond pas.", "QUOTE_INTEGRITY", 500);
  return { pdf, filename: quote.number + "-v" + revision.version + ".pdf", sha256: revision.pdfSha256 };
}

export async function getPublicQuotePdf(token: string) {
  const { quote, revision } = await publicRevision(token);
  return exactPdf(quote, revision);
}

export async function decideQuote(token: string, rawInput: unknown, clientIp: string | null) {
  const input = parse(quoteDecisionSchema, rawInput);
  const { quote, revision, tokenHash } = await publicRevision(token);
  if (!revision.pdfSha256 || !safeEqual(revision.pdfSha256, input.pdfSha256)) throw stale();
  if (quote.status !== "SENT") throw immutable();
  const content = read(revision.content);
  if (input.decision === "sign" && reducedVatNotice(content) && input.reducedVatAccepted !== true) {
    throw new ValidationError("Confirmez séparément la certification de TVA réduite.");
  }
  if (input.decision === "sign") await exactPdf(quote, revision);
  const status = input.decision === "sign" ? "SIGNED" : "REFUSED";
  return db.$transaction(async (tx) => {
    // All quote mutations take the Quote row first. This CAS prevents concurrent refusal, signature and rotation.
    await claim(tx, quote, quote.lockVersion, { status });
    const decidedAt = new Date();
    const active = await tx.quoteRevision.findFirst({
      where: {
        quoteId: quote.id,
        version: revision.version,
        shareTokenHash: tokenHash,
        shareRevokedAt: null,
        expiresAt: { gt: decidedAt },
        quote: { client: { anonymizedAt: null, organizationId: quote.organizationId } },
      },
      select: { pdfSha256: true },
    });
    if (!active || active.pdfSha256 !== input.pdfSha256) throw gone();
    if (input.decision === "sign") {
      await tx.quoteSignature.create({
        data: {
          quoteId: quote.id,
          version: revision.version,
          signedAt: decidedAt,
          signerName: input.signerName,
          signerIp: clientIp && isIP(clientIp) ? clientIp : null,
          consentText: quoteConsentText(content),
          pdfSha256: input.pdfSha256,
        },
      });
    } else {
      await tx.quoteRevision.update({
        where: { quoteId_version: { quoteId: quote.id, version: revision.version } },
        data: { refusedAt: decidedAt },
      });
    }
    await audit(
      {
        organizationId: quote.organizationId,
        actorId: null,
        action: "quote." + input.decision,
        entityType: "quote",
        entityId: quote.id,
        after: { version: revision.version, decidedAt, pdfSha256: input.pdfSha256 },
      },
      tx,
    );
    return { number: quote.number, version: revision.version, status, decidedAt, pdfSha256: input.pdfSha256 };
  });
}

export async function getQuoteProof(ctx: ServiceContext, id: string, version?: number) {
  const quote = await scoped(ctx, id);
  const evidence = await db.quoteSignature.findUnique({
    where: { quoteId_version: { quoteId: id, version: version ?? quote.currentVersion } },
  });
  if (!evidence) throw gone();
  const revision = await revisionFor(quote, db, evidence.version);
  return {
    schema: mode,
    quoteNumber: quote.number,
    version: evidence.version,
    signedAt: evidence.signedAt,
    signerName: evidence.signerName,
    signerIp: evidence.signerIp,
    consentText: evidence.consentText,
    pdfSha256: evidence.pdfSha256,
    pdfFilename: quote.number + "-v" + revision.version + ".pdf",
    sentAt: revision.sentAt,
  };
}
