import { describe, expect, it } from "vitest";
import { quoteContentSchema, quoteDraftSchema } from "@/lib/validation/quotes";
import { quoteConsentText, quoteTotals, reducedVatNotice } from "@/server/domain/quote-totals";

const content = (lots: unknown, discountBps = 0) =>
  quoteContentSchema.parse({ title: "Rénovation", lots, discountBps });
function line(unitPriceCents: number, vatRateBps: number, quantityMilli = 1000, kind = "BASE") {
  return { description: "Ouvrage", unit: "m²", quantityMilli, unitPriceCents, vatRateBps, kind };
}

describe("calcul des devis", () => {
  it("arrondit les lignes et la TVA par taux, avec quantités décimales et options", () => {
    const quote = content([
      {
        title: "Dépose",
        lines: [line(37, 550, 1500), line(33, 550), line(99900, 2000, 1000, "OPTION_EXCLUDED")],
      },
      { title: "Pose", lines: [line(1024, 1000, 2500, "OPTION_INCLUDED"), line(1201, 2000), line(500, 0)] },
    ]);
    expect(quoteTotals(quote)).toMatchObject({
      lots: [
        { netCents: 89, lineNetCents: [56, 33, 99900] },
        { netCents: 4261, lineNetCents: [2560, 1201, 500] },
      ],
      vat: [
        { rateBps: 0, netCents: 500, taxCents: 0 },
        { rateBps: 550, netCents: 89, taxCents: 5 },
        { rateBps: 1000, netCents: 2560, taxCents: 256 },
        { rateBps: 2000, netCents: 1201, taxCents: 240 },
      ],
      netCents: 4350,
      vatCents: 501,
      grossCents: 4851,
    });
    expect(quoteConsentText(quote)).toContain(reducedVatNotice(quote));
  });

  it("applique une seule remise par base de TVA avant de calculer la taxe", () => {
    const quote = content([{ title: "Pose", lines: [line(105, 550), line(105, 2000)] }], 1000);
    expect(quoteTotals(quote)).toMatchObject({
      beforeDiscountCents: 210,
      discountCents: 22,
      netCents: 188,
      vatCents: 24,
      grossCents: 212,
    });
  });

  it("ne demande pas la certification pour une option réduite hors total", () => {
    const quote = content([{ title: "Option", lines: [line(500, 550, 1000, "OPTION_EXCLUDED")] }]);
    expect(reducedVatNotice(quote)).toBeNull();
    expect(quoteTotals(quote).grossCents).toBe(0);
  });

  it("refuse un montant fourni côté client, les taux inconnus et les nombres flottants", () => {
    expect(
      quoteDraftSchema.safeParse({ clientId: "x", content: { title: "Projet" }, grossCents: 1 }).success,
    ).toBe(false);
    expect(
      quoteContentSchema.safeParse({ title: "Projet", lots: [{ title: "Pose", lines: [line(50, 5)] }] })
        .success,
    ).toBe(false);
    expect(
      quoteContentSchema.safeParse({ title: "Projet", lots: [{ title: "Pose", lines: [line(0.5, 550)] }] })
        .success,
    ).toBe(false);
    expect(
      quoteContentSchema.safeParse({ title: "Projet", lots: [{ title: "Pose", lines: [line(50, 550, 0)] }] })
        .success,
    ).toBe(false);
  });
});
