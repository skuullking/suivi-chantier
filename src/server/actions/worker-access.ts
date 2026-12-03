"use server";

import { revalidatePath } from "next/cache";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import type { ActionState } from "@/lib/action-state";
import { getAuthContext, homePathForRole, requireOwner } from "@/server/auth/context";
import { SESSION_COOKIE, sessionCookieOptions } from "@/server/auth/session";
import { WORKER_DEVICE_COOKIE } from "@/server/auth/worker-device";
import { consumeRateLimit } from "@/server/security/rate-limit";
import { clientIpFromHeaders } from "@/server/security/request";
import {
  activateWorkerAccess,
  createWorkerAccess,
  resetWorkerAccess,
  signInWorker,
} from "@/server/services/worker-access";
import { toActionError } from "./helpers";

const pinSchema = z.string().regex(/^[0-9]{4}$/);

export async function createWorkerAccessAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const ctx = await requireOwner();
  const name = z.string().trim().min(2).max(100).safeParse(formData.get("workerName"));
  if (!name.success) return { error: "Saisissez le nom de l’ouvrier (2 à 100 caractères)." };
  try {
    const { url } = await createWorkerAccess(ctx, name.data);
    revalidatePath("/app/equipe");
    return { ok: true, message: "Lien prêt à transmettre.", data: { url } };
  } catch (error) {
    return toActionError(error);
  }
}

export async function resetWorkerAccessAction(membershipId: string): Promise<ActionState> {
  const ctx = await requireOwner();
  if (!z.string().min(1).max(64).safeParse(membershipId).success)
    return { error: "Accès terrain introuvable." };
  try {
    const { url } = await resetWorkerAccess(ctx, membershipId);
    revalidatePath("/app/equipe");
    return { ok: true, message: "Ancien accès révoqué. Nouveau lien prêt à transmettre.", data: { url } };
  } catch (error) {
    return toActionError(error);
  }
}

async function requestMeta() {
  const h = await headers();
  return { ip: clientIpFromHeaders(h), userAgent: h.get("user-agent") };
}

export async function activateWorkerAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  if (await getAuthContext()) return { error: "Déconnectez-vous du compte ouvert avant d’activer ce lien." };
  const token = z
    .string()
    .regex(/^[A-Za-z0-9_-]{43}$/)
    .safeParse(formData.get("activation"));
  if (!token.success) return { error: "Rouvrez le lien reçu de votre responsable." };
  const pin = pinSchema.safeParse(formData.get("pin"));
  if (!pin.success) return { error: "Choisissez un code PIN à 4 chiffres." };
  if (pin.data !== formData.get("pinConfirmation"))
    return { error: "Les deux codes PIN ne correspondent pas." };

  try {
    const meta = await requestMeta();
    const limit = await consumeRateLimit(`worker-activate:${meta.ip}`, 30, 900, { fixed: true });
    if (!limit.allowed) return { error: "Trop de tentatives. Réessayez dans 15 minutes." };
    const { session, device } = await activateWorkerAccess(token.data, pin.data, meta);
    const cookieStore = await cookies();
    cookieStore.set(SESSION_COOKIE, session.token, sessionCookieOptions(session.expiresAt));
    cookieStore.set(WORKER_DEVICE_COOKIE, device, {
      ...sessionCookieOptions(session.expiresAt),
      // Next may fetch the redirect target using cookies from the originating route.
      // Keep this host-only cookie available when returning from /w/moi to /terrain.
      sameSite: "strict",
      expires: new Date(Date.now() + 180 * 24 * 60 * 60 * 1000),
    });
  } catch (error) {
    return toActionError(error);
  }
  redirect("/w");
}

export async function signInWorkerAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const ctx = await getAuthContext();
  if (ctx) redirect(homePathForRole(ctx.role));
  const pin = pinSchema.safeParse(formData.get("pin"));
  if (!pin.success) return { error: "Saisissez votre code PIN à 4 chiffres." };
  try {
    const cookieStore = await cookies();
    const device = cookieStore.get(WORKER_DEVICE_COOKIE)?.value;
    if (!device) return { error: "Sur ce téléphone, ouvrez d’abord le lien envoyé par votre responsable." };
    const session = await signInWorker(device, pin.data, await requestMeta());
    cookieStore.set(SESSION_COOKIE, session.token, sessionCookieOptions(session.expiresAt));
  } catch (error) {
    return toActionError(error);
  }
  redirect("/w");
}
