import { publicQuoteRequest } from "@/server/public-quote-http";
import { quoteHandler, quotePdfResponse } from "@/server/quote-http";
import { getPublicQuotePdf } from "@/server/services/quotes";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function GET(request: Request) {
  return quoteHandler(async () => {
    const { token } = await publicQuoteRequest(request, false);
    return quotePdfResponse(await getPublicQuotePdf(token));
  });
}
