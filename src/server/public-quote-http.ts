import { isIP } from "node:net";
import { hashToken } from "@/server/auth/tokens";
import { RateLimitError } from "@/server/errors";
import { quoteBearer } from "@/server/quote-http";
import { consumeRateLimit } from "@/server/security/rate-limit";
import { clientIpFromHeaders } from "@/server/security/request";

export async function publicQuoteRequest(request: Request, mutation: boolean) {
  const token = quoteBearer(request);
  const candidate = clientIpFromHeaders(request.headers);
  const ip = isIP(candidate) ? candidate : null;
  const budget = await consumeRateLimit(
    "public-quote:" + (mutation ? "decision:" : "read:") + hashToken(ip ?? "unknown"),
    mutation ? 25 : 180,
    600,
    { fixed: true },
  );
  if (!budget.allowed) throw new RateLimitError();
  return { token, ip };
}
