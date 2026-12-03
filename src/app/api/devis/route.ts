import { quoteBody, quoteHandler, quoteJson, quoteManager, quoteQueryNumber } from "@/server/quote-http";
import { createQuote, listQuotes } from "@/server/services/quotes";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function GET(request: Request) {
  return quoteHandler(async () =>
    quoteJson(await listQuotes(await quoteManager(), quoteQueryNumber(request, "page", 100_000))),
  );
}

export function POST(request: Request) {
  return quoteHandler(async () =>
    quoteJson(await createQuote(await quoteManager(request), await quoteBody(request)), 201),
  );
}
