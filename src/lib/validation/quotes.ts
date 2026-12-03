import { z } from "zod";

const short = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\x00-\x1f\x7f]+$/u);
const long = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .regex(/^[^\x00-\x08\x0b\x0c\x0e-\x1f\x7f]*$/u);
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/u);

export const QUOTE_MAX_LINES = 300;
export const QUOTE_TVA_BPS = [0, 550, 1000, 2000] as const;
const tva = z.union([z.literal(0), z.literal(550), z.literal(1000), z.literal(2000)]);

export const quoteLineSchema = z.strictObject({
  description: short(240),
  unit: short(20),
  quantityMilli: z.number().int().min(1).max(10_000_000),
  unitPriceCents: z.number().int().min(0).max(100_000_000),
  vatRateBps: tva,
  kind: z.enum(["BASE", "OPTION_INCLUDED", "OPTION_EXCLUDED"]).default("BASE"),
});

export const quoteContentSchema = z
  .strictObject({
    title: short(160),
    workAddress: long(500).default(""),
    executionTerms: long(1000).default(""),
    conditions: long(3000).default(""),
    paymentTerms: long(1000).default(""),
    validityDays: z.number().int().min(1).max(365).default(30),
    discountBps: z.number().int().min(0).max(10_000).default(0),
    issuer: z
      .strictObject({
        legalName: short(180).optional(),
        address: long(500).optional(),
        siret: z
          .string()
          .regex(/^\d{14}$/u)
          .optional(),
        vatNumber: short(25).optional(),
        insurance: long(1000).optional(),
        legalMentions: long(3000).optional(),
        brandColor: z
          .string()
          .regex(/^#[0-9a-f]{6}$/iu)
          .optional(),
      })
      .default({}),
    lots: z
      .array(z.strictObject({ title: short(160), lines: z.array(quoteLineSchema).max(QUOTE_MAX_LINES) }))
      .max(40)
      .default([]),
    zeroVatReason: long(500).optional(),
  })
  .refine((content) => content.lots.reduce((sum, lot) => sum + lot.lines.length, 0) <= QUOTE_MAX_LINES, {
    path: ["lots"],
    message: "Un devis ne peut contenir que 300 lignes.",
  });

export const quoteDraftSchema = z.strictObject({
  clientId: id,
  siteId: id.nullable().optional(),
  content: quoteContentSchema,
});

export const quoteLockSchema = z.strictObject({
  lockVersion: z.number().int().positive().max(2_000_000_000),
});
export const quoteUpdateSchema = quoteDraftSchema.extend(quoteLockSchema.shape);
export const quoteAcceptSchema = z.strictObject({
  decision: z.literal("sign"),
  accepted: z.literal(true),
  reducedVatAccepted: z.boolean().optional(),
  signerName: short(120).refine((name) => /\p{L}/u.test(name), "Indiquez le nom du signataire."),
  pdfSha256: z.string().regex(/^[0-9a-f]{64}$/u),
});
export const quoteDecisionSchema = z.discriminatedUnion("decision", [
  quoteAcceptSchema,
  z.strictObject({ decision: z.literal("refuse"), pdfSha256: z.string().regex(/^[0-9a-f]{64}$/u) }),
]);

export type QuoteContent = z.output<typeof quoteContentSchema>;
export type QuoteDraftInput = z.input<typeof quoteDraftSchema>;
export type QuoteLine = z.output<typeof quoteLineSchema>;
