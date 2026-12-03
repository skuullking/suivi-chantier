import { quoteBody, quoteHandler, quoteJson, quoteManager, quoteQueryNumber } from "@/server/quote-http";
import { getQuote, updateQuote } from "@/server/services/quotes";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Segment = { params: Promise<{ id: string }> };
export function GET(request: Request, { params }: Segment) {
  return quoteHandler(async () =>
    quoteJson(
      await getQuote(
        await quoteManager(),
        (await params).id,
        quoteQueryNumber(request, "version", 999_999_999),
      ),
    ),
  );
}

export function PATCH(request: Request, { params }: Segment) {
  return quoteHandler(async () =>
    quoteJson(await updateQuote(await quoteManager(request), (await params).id, await quoteBody(request))),
  );
}
