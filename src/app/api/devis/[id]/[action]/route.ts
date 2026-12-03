import { NotFoundError } from "@/server/errors";
import {
  quoteHandler,
  quoteHeaders,
  quoteJson,
  quoteLock,
  quoteManager,
  quotePdfResponse,
  quoteQueryNumber,
} from "@/server/quote-http";
import {
  changeQuoteShare,
  getQuotePdf,
  getQuoteProof,
  issueQuote,
  reviseQuote,
} from "@/server/services/quotes";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Segment = { params: Promise<{ id: string; action: string }> };
export function GET(request: Request, { params }: Segment) {
  return quoteHandler(async () => {
    const ctx = await quoteManager();
    const { id, action } = await params;
    const version = quoteQueryNumber(request, "version", 999_999_999);
    if (action === "pdf") return quotePdfResponse(await getQuotePdf(ctx, id, version));
    if (action === "preuve") {
      const proof = await getQuoteProof(ctx, id, version);
      return Response.json(proof, {
        headers: {
          ...quoteHeaders,
          "Content-Disposition":
            'attachment; filename="' + proof.quoteNumber + "-v" + proof.version + '-preuve.json"',
        },
      });
    }
    throw new NotFoundError();
  });
}

export function POST(request: Request, { params }: Segment) {
  return quoteHandler(async () => {
    const ctx = await quoteManager(request);
    const { id, action } = await params;
    if (!["emettre", "reviser", "lien", "revoquer"].includes(action)) throw new NotFoundError();
    const lockVersion = await quoteLock(request);
    if (action === "emettre") return quoteJson(await issueQuote(ctx, id, lockVersion));
    if (action === "reviser") return quoteJson(await reviseQuote(ctx, id, lockVersion), 201);
    return quoteJson(await changeQuoteShare(ctx, id, lockVersion, action === "lien"));
  });
}
