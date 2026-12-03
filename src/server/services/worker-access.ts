import type { ServiceContext } from "@/server/auth/context";
import { hashPassword, verifyPassword } from "@/server/auth/password";
import { createSession, type SessionMeta } from "@/server/auth/session";
import { generateToken, hashToken } from "@/server/auth/tokens";
import { db } from "@/server/db";
import { appUrl } from "@/server/env";
import { AppError, NotFoundError } from "@/server/errors";
import { assertCan } from "@/server/permissions/can";
import { consumeRateLimit } from "@/server/security/rate-limit";
import { audit } from "./audit";
import { assertMemberLimit } from "./plan-limits";

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const validToken = /^[A-Za-z0-9_-]{43}$/;
const validPin = /^[0-9]{4}$/;
const invalidInvite = () =>
  new AppError(
    "Ce lien a expiré ou a déjà été utilisé. Demandez un nouveau lien à votre responsable.",
    "WORKER_INVITE_INVALID",
    410,
  );
const invalidDevice = () =>
  new AppError(
    "Ce téléphone n’est plus associé. Demandez un nouveau lien à votre responsable.",
    "WORKER_DEVICE_INVALID",
    401,
  );

function inviteData(token: string) {
  return { invitationHash: hashToken(token), invitationUntil: new Date(Date.now() + INVITE_TTL_MS) };
}

export async function createWorkerAccess(ctx: ServiceContext, name: string) {
  assertCan(ctx.actor, "members.manage", { organizationId: ctx.organizationId });
  await assertMemberLimit(ctx.organizationId, 1);
  const token = generateToken();
  const membership = await db.$transaction(async (tx) => {
    const user = await tx.user.create({ data: { name, passwordHash: "!terrain-pin-only" } });
    const member = await tx.membership.create({
      data: {
        userId: user.id,
        organizationId: ctx.organizationId,
        role: "WORKER",
        workerAccess: { create: inviteData(token) },
      },
    });
    await audit(
      {
        organizationId: ctx.organizationId,
        actorId: ctx.userId,
        action: "worker_access.created",
        entityType: "Membership",
        entityId: member.id,
        ip: ctx.ip,
      },
      tx,
    );
    return member;
  });
  return { membershipId: membership.id, url: appUrl(`/terrain/activation#${token}`) };
}

export async function resetWorkerAccess(ctx: ServiceContext, membershipId: string) {
  assertCan(ctx.actor, "members.manage", { organizationId: ctx.organizationId });
  const token = generateToken();
  await db.$transaction(async (tx) => {
    const membership = await tx.membership.findFirst({
      where: {
        id: membershipId,
        organizationId: ctx.organizationId,
        role: "WORKER",
        workerAccess: { isNot: null },
      },
    });
    if (!membership) throw new NotFoundError("Accès terrain introuvable.");
    await tx.workerAccess.update({
      where: { membershipId },
      data: { ...inviteData(token), deviceHash: null, pinHash: null },
    });
    await tx.session.deleteMany({ where: { userId: membership.userId, organizationId: ctx.organizationId } });
    await audit(
      {
        organizationId: ctx.organizationId,
        actorId: ctx.userId,
        action: "worker_access.reset",
        entityType: "Membership",
        entityId: membershipId,
        ip: ctx.ip,
      },
      tx,
    );
  });
  return { url: appUrl(`/terrain/activation#${token}`) };
}

export async function activateWorkerAccess(token: string, pin: string, meta: SessionMeta = {}) {
  if (!validToken.test(token) || !validPin.test(pin)) throw invalidInvite();
  const invitationHash = hashToken(token);
  const pending = await db.workerAccess.findUnique({
    where: { invitationHash },
    include: { membership: true },
  });
  if (
    !pending?.invitationUntil ||
    pending.invitationUntil <= new Date() ||
    pending.membership.role !== "WORKER"
  )
    throw invalidInvite();

  const device = generateToken();
  // The random device secret is not stored in the DB and protects a low-entropy PIN against offline guessing.
  const pinHash = await hashPassword(`${device}:${pin}`);
  const session = await db.$transaction(async (tx) => {
    const { userId, organizationId } = pending.membership;
    const claimed = await tx.workerAccess.updateMany({
      where: {
        membershipId: pending.membershipId,
        invitationHash,
        invitationUntil: { gt: new Date() },
        membership: { role: "WORKER" },
      },
      data: { invitationHash: null, invitationUntil: null, deviceHash: hashToken(device), pinHash },
    });
    if (!claimed.count) throw invalidInvite();
    await tx.user.update({ where: { id: userId }, data: { lastLoginAt: new Date() } });
    return createSession(userId, organizationId, meta, tx, true);
  });
  return { session, device };
}

export async function signInWorker(device: string, pin: string, meta: SessionMeta = {}) {
  if (!validToken.test(device)) throw invalidDevice();
  if (!validPin.test(pin)) throw new AppError("Saisissez un code PIN à 4 chiffres.");
  const deviceHash = hashToken(device);
  const attempts = await consumeRateLimit(`worker-pin:${deviceHash}`, 5, 15 * 60, { fixed: true });
  if (!attempts.allowed)
    throw new AppError("Trop de tentatives. Réessayez dans 15 minutes.", "WORKER_PIN_LIMIT", 429);
  const daily = await consumeRateLimit(`worker-pin-day:${deviceHash}`, 15, 86400, { fixed: true });
  if (!daily.allowed)
    throw new AppError(
      "Trop de tentatives. Réessayez demain ou demandez un nouveau lien.",
      "WORKER_PIN_LIMIT",
      429,
    );
  const access = await db.workerAccess.findUnique({ where: { deviceHash }, include: { membership: true } });
  if (!access?.pinHash || access.membership.role !== "WORKER") throw invalidDevice();
  if (!(await verifyPassword(access.pinHash, `${device}:${pin}`)))
    throw new AppError("Code PIN incorrect.", "WORKER_PIN_INVALID", 401);

  const { userId, organizationId } = access.membership;
  const session = await db.$transaction(async (tx) => {
    // Lock the same row as reset, rechecking device and PIN hash to rule out stale sign-ins.
    const current = await tx.workerAccess.updateMany({
      where: {
        membershipId: access.membershipId,
        deviceHash,
        pinHash: access.pinHash,
        membership: { role: "WORKER" },
      },
      data: { deviceHash },
    });
    if (!current.count) throw invalidDevice();
    await tx.user.update({ where: { id: userId }, data: { lastLoginAt: new Date() } });
    return createSession(userId, organizationId, meta, tx, true);
  });
  return session;
}
