import { quoteLockSchema } from "@/lib/validation/quotes";
import { getAuthContext } from "@/server/auth/context";
import { AppError, ForbiddenError, NotFoundError, UnauthorizedError, ValidationError } from "@/server/errors";
import { isSameOrigin } from "@/server/security/request";

export const quoteHeaders = {
  "Cache-Control": "private, no-store, max-age=0",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "X-Content-Type-Options": "nosniff",
  Vary: "Authorization, Cookie",
};

export const quoteJson = (data: unknown, status = 200) =>
  Response.json(data, { headers: quoteHeaders, status });

export async function quoteHandler(handle: () => Promise<Response>) {
  try {
    return await handle();
  } catch (error) {
    if (error instanceof AppError) {
      return quoteJson(
        {
          error: {
            code: error.code,
            message: error.message,
            ...(error instanceof ValidationError ? { fields: error.fieldErrors } : {}),
          },
        },
        error.status,
      );
    }
    throw error;
  }
}

export async function quoteManager(request?: Request) {
  const ctx = await getAuthContext();
  if (!ctx) throw new UnauthorizedError();
  if (ctx.role === "WORKER") throw new ForbiddenError();
  if (request && !isSameOrigin(request)) throw new ForbiddenError("Origine de requête non autorisée.");
  return ctx;
}

export async function quoteBody(request: Request) {
  const maxBytes = 512 * 1024;
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) {
    throw new AppError("Le corps doit être en JSON.", "UNSUPPORTED_CONTENT_TYPE", 415);
  }
  if (Number(request.headers.get("content-length")) > maxBytes) {
    throw new AppError("Le devis est trop volumineux.", "BODY_TOO_LARGE", 413);
  }
  const reader = request.body?.getReader();
  if (!reader) throw new ValidationError("Corps JSON manquant.");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let body = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new AppError("Le devis est trop volumineux.", "BODY_TOO_LARGE", 413);
      }
      body += decoder.decode(value, { stream: true });
    }
    return JSON.parse(body + decoder.decode()) as unknown;
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new ValidationError("Corps JSON invalide.");
  }
}

export async function quoteLock(request: Request) {
  const lock = quoteLockSchema.safeParse(await quoteBody(request));
  if (!lock.success) throw new ValidationError("Indiquez le lockVersion du devis.");
  return lock.data.lockVersion;
}

export function quoteQueryNumber(request: Request, key: string, max: number) {
  const value = new URL(request.url).searchParams.get(key);
  if (value === null) return undefined;
  if (!/^\d{1,9}$/u.test(value) || Number(value) < 1 || Number(value) > max) {
    throw new ValidationError("Paramètre " + key + " invalide.");
  }
  return Number(value);
}

export function quoteBearer(request: Request) {
  const match = /^Bearer ([a-zA-Z0-9_-]{43})$/iu.exec(request.headers.get("authorization") ?? "");
  if (!match) throw new NotFoundError("Ce devis ou son lien n’est plus disponible.");
  return match[1]!;
}

export const quotePdfResponse = ({
  pdf,
  filename,
  sha256,
}: {
  pdf: Buffer;
  filename: string;
  sha256: string;
}) =>
  new Response(new Uint8Array(pdf), {
    headers: {
      ...quoteHeaders,
      "Content-Type": "application/pdf",
      "Content-Disposition": 'attachment; filename="' + filename + '"',
      "X-Document-SHA256": sha256,
    },
  });
