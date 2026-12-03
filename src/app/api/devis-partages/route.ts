import { publicQuoteRequest } from "@/server/public-quote-http";
import { quoteBody, quoteHandler, quoteJson } from "@/server/quote-http";
import { decideQuote, getPublicQuote } from "@/server/services/quotes";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function GET(request: Request) {
  return quoteHandler(async () => {
    const { token } = await publicQuoteRequest(request, false);
    return quoteJson(await getPublicQuote(token));
  });
}

export function POST(request: Request) {
  return quoteHandler(async () => {
    const { token, ip } = await publicQuoteRequest(request, true);
    return quoteJson(await decideQuote(token, await quoteBody(request), ip));
  });
}
