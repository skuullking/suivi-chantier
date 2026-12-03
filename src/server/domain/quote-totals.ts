import type { QuoteContent, QuoteLine } from "@/lib/validation/quotes";

/** Positive values only; every intermediate is an integer (BigInt before rounding). */
const rounded = (numerator: bigint, denominator: bigint) => (numerator + denominator / 2n) / denominator;

export function quoteLineNetCents(line: QuoteLine): number {
  return Number(rounded(BigInt(line.quantityMilli) * BigInt(line.unitPriceCents), 1000n));
}

export function quoteTotals(content: QuoteContent) {
  const bases = new Map<number, bigint>();
  let totalBeforeDiscount = 0n;
  const lots = content.lots.map((lot) => {
    let net = 0;
    const lineNets = lot.lines.map((line) => {
      const amount = quoteLineNetCents(line);
      if (line.kind !== "OPTION_EXCLUDED") {
        net += amount;
        totalBeforeDiscount += BigInt(amount);
        bases.set(line.vatRateBps, (bases.get(line.vatRateBps) ?? 0n) + BigInt(amount));
      }
      return amount;
    });
    return { netCents: net, lineNetCents: lineNets };
  });
  const vat = [...bases.entries()]
    .sort(([a], [b]) => a - b)
    .map(([rateBps, base]) => {
      const discount = rounded(base * BigInt(content.discountBps), 10_000n);
      const net = base - discount;
      return {
        rateBps,
        netCents: Number(net),
        taxCents: Number(rounded(net * BigInt(rateBps), 10_000n)),
        discountCents: Number(discount),
      };
    });
  const netCents = vat.reduce((sum, row) => sum + row.netCents, 0);
  const vatCents = vat.reduce((sum, row) => sum + row.taxCents, 0);
  return {
    lots,
    vat,
    beforeDiscountCents: Number(totalBeforeDiscount),
    discountCents: Number(totalBeforeDiscount) - netCents,
    netCents,
    vatCents,
    grossCents: netCents + vatCents,
  };
}

export const REDUCED_VAT_NOTICE =
  "Le client certifie, en acceptant ce devis, que les travaux aux taux réduits mentionnés remplissent les conditions d’application de ces taux.";
export const QUOTE_CONSENT_TEXT =
  "Bon pour accord : j’ai lu ce devis et j’accepte son contenu et ses conditions.";
export const quoteConsentText = (content: QuoteContent) =>
  [QUOTE_CONSENT_TEXT, reducedVatNotice(content)].filter(Boolean).join(" ");
export function reducedVatNotice(content: QuoteContent) {
  return content.lots.some(({ lines }) =>
    lines.some(
      ({ kind, vatRateBps }) => kind !== "OPTION_EXCLUDED" && (vatRateBps === 550 || vatRateBps === 1000),
    ),
  )
    ? REDUCED_VAT_NOTICE
    : null;
}
