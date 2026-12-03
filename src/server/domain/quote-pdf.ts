import type { QuoteContent } from "@/lib/validation/quotes";
import { QUOTE_CONSENT_TEXT, quoteTotals, reducedVatNotice } from "./quote-totals";

export type QuoteParties = {
  issuer: { name: string; address: string; phone: string | null; email: string | null };
  client: { name: string; companyName: string | null; address: string };
  workAddress: string;
  timeZone: string;
};

const money = (cents: number) =>
  new Intl.NumberFormat("fr-FR", {
    style: "currency",
    currency: "EUR",
  }).format(cents / 100);
const number = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 3 });

/** Normalize typographic whitespace. Reject other unsupported glyphs rather than sign garbled text. */
const normalize = (text: string) =>
  text
    .normalize("NFC")
    .replace(/[\u00a0\u202f\t]/gu, " ")
    .replace(/\r\n?/gu, "\n");
const notWinAnsi = /[^\u0020-\u007e\u00a1-\u00ff\n€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]/u;
export function validateQuotePdfText(content: QuoteContent, parties: QuoteParties) {
  function supports(value: unknown): boolean {
    if (typeof value === "string") return !notWinAnsi.test(normalize(value));
    if (value && typeof value === "object") return Object.values(value).every(supports);
    return true;
  }
  return supports(content) && supports(parties);
}

export async function renderQuotePdf(input: {
  content: QuoteContent;
  parties: QuoteParties;
  version: number;
  quoteNumber: string | null;
  sentAt?: Date;
  expiresAt?: Date;
  logo?: Buffer | null;
}) {
  const { content, parties, quoteNumber, sentAt, expiresAt, logo } = input;
  const { default: PDFDocument } = await import("pdfkit");
  const totals = quoteTotals(content);
  const date = new Intl.DateTimeFormat("fr-FR", {
    dateStyle: "long",
    timeStyle: "short",
    timeZone: parties.timeZone,
  });
  const doc = new PDFDocument({
    size: "A4",
    margins: { top: 50, bottom: 60, left: 52, right: 52 },
    bufferPages: true,
    info: {
      Title: normalize("Devis " + (quoteNumber ?? "brouillon")),
      Author: normalize(parties.issuer.name),
      Creator: "Ouvrivo",
    },
  });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.once("error", reject);
    doc.once("end", () => resolve(Buffer.concat(chunks)));
  });
  const accent = content.issuer.brandColor ?? "#e8b900";
  const line = (value: string, size = 10, bold = false) =>
    doc
      .font(bold ? "Helvetica-Bold" : "Helvetica")
      .fontSize(size)
      .fillColor("#121212")
      .text(normalize(value));
  const section = (title: string, value: string) => {
    if (!value) return;
    if (doc.y > doc.page.height - doc.page.margins.bottom - 42) doc.addPage();
    line(title, 11, true);
    line(value);
    doc.moveDown(0.7);
  };
  if (logo) {
    // Invalid/unsupported logo should not lose the quote or change its financial content.
    try {
      doc.image(logo, 52, doc.y, { fit: [118, 45] });
      doc.y += 53;
    } catch {
      /* Branding is optional. */
    }
  }
  line("DEVIS", 28, true);
  line((quoteNumber ?? "BROUILLON — non contractuel") + " · Version " + input.version, 12, true);
  line(content.title, 15, true);
  if (sentAt) line("Émis le " + date.format(sentAt));
  if (expiresAt) line("Valable jusqu’au " + date.format(expiresAt));
  doc.moveDown(1);
  section(
    "Entreprise",
    [
      parties.issuer.name,
      parties.issuer.address,
      [parties.issuer.phone, parties.issuer.email].filter(Boolean).join(" · "),
      content.issuer.siret ? "SIRET : " + content.issuer.siret : "",
      content.issuer.vatNumber ? "TVA : " + content.issuer.vatNumber : "",
    ]
      .filter(Boolean)
      .join("\n"),
  );
  section(
    "Client",
    [parties.client.name, parties.client.companyName, parties.client.address].filter(Boolean).join("\n"),
  );
  section("Lieu des travaux", parties.workAddress);
  section("Exécution", content.executionTerms);

  for (const [lotIndex, lot] of content.lots.entries()) {
    if (doc.y > doc.page.height - doc.page.margins.bottom - 80) doc.addPage();
    const y = doc.y;
    doc.rect(52, y, 4, 17).fill(accent);
    doc.x = 64;
    line(lot.title, 13, true);
    doc.x = 52;
    doc.moveDown(0.35);
    for (const [lineIndex, item] of lot.lines.entries()) {
      if (doc.y > doc.page.height - doc.page.margins.bottom - 74) doc.addPage();
      const net = totals.lots[lotIndex]!.lineNetCents[lineIndex]!;
      const option =
        item.kind === "OPTION_EXCLUDED"
          ? " · option non incluse"
          : item.kind === "OPTION_INCLUDED"
            ? " · option incluse"
            : "";
      line(item.description, 10, true);
      line(
        number.format(item.quantityMilli / 1000) +
          " " +
          item.unit +
          " × " +
          money(item.unitPriceCents) +
          " HT · TVA " +
          number.format(item.vatRateBps / 100) +
          " % · " +
          money(net) +
          " HT" +
          option,
        9,
      );
      doc.moveDown(0.3);
    }
    line("Sous-total du lot HT : " + money(totals.lots[lotIndex]!.netCents), 10, true);
    doc.moveDown(0.9);
  }
  if (doc.y > doc.page.height - doc.page.margins.bottom - 155) doc.addPage();
  line("Récapitulatif financier", 14, true);
  if (totals.discountCents) line("Remise : " + money(totals.discountCents));
  line("Total HT : " + money(totals.netCents));
  for (const row of totals.vat) {
    line(
      "TVA " +
        number.format(row.rateBps / 100) +
        " % : " +
        money(row.taxCents) +
        " sur " +
        money(row.netCents) +
        " HT",
    );
  }
  line("Total TVA : " + money(totals.vatCents));
  line("Total TTC : " + money(totals.grossCents), 16, true);
  doc.moveDown();

  section("Paiement", content.paymentTerms);
  section("Conditions", content.conditions);
  section("Assurance", content.issuer.insurance ?? "");
  section("Mentions légales", content.issuer.legalMentions ?? "");
  section("TVA à 0 %", content.zeroVatReason ?? "");
  if (reducedVatNotice(content)) section("Certification pour TVA réduite", reducedVatNotice(content)!);
  if (sentAt) section("Accord du client", QUOTE_CONSENT_TEXT);

  const { start, count } = doc.bufferedPageRange();
  for (let i = start; i < start + count; i++) {
    doc.switchToPage(i);
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc
      .font("Helvetica")
      .fontSize(9)
      .fillColor("#57534e")
      .text(
        normalize(
          (quoteNumber ?? "Brouillon") +
            " · Version " +
            input.version +
            " · " +
            (i - start + 1) +
            "/" +
            count,
        ),
        52,
        doc.page.height - 33,
        { lineBreak: false },
      );
    doc.page.margins.bottom = bottom;
  }
  doc.end();
  return done;
}
