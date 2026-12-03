import { describe, expect, it } from "vitest";
import { resolveSession } from "@/server/auth/session";
import { hashToken } from "@/server/auth/tokens";
import { db } from "@/server/db";
import { changeMemberRole, removeMember } from "@/server/services/team";
import {
  activateWorkerAccess,
  createWorkerAccess,
  resetWorkerAccess,
  signInWorker,
} from "@/server/services/worker-access";
import { addMember, createOrganization } from "./helpers";

const tokenOf = (url: string) => new URL(url).hash.slice(1);

describe("accès terrain sans Meta", () => {
  it("crée un ouvrier sans e-mail et sans message externe, avec session de 90 jours et lien à usage unique", async () => {
    const { ownerCtx } = await createOrganization();
    const invitation = await createWorkerAccess(ownerCtx, "Nicolas Terrain");
    const token = tokenOf(invitation.url);
    const member = await db.membership.findUniqueOrThrow({
      where: { id: invitation.membershipId },
      include: { user: true, workerAccess: true },
    });
    expect(member.user.email).toBeNull();
    expect(member.role).toBe("WORKER");
    expect(member.workerAccess?.invitationHash).toBe(hashToken(token));
    expect(await db.messageLog.count()).toBe(0);
    const { session, device } = await activateWorkerAccess(token, "0381");
    expect(session.expiresAt.getTime() - Date.now()).toBeGreaterThan(89 * 86400_000);
    expect(await resolveSession(session.token)).toMatchObject({
      role: "WORKER",
      orgId: ownerCtx.organizationId,
    });
    const enrolled = await db.workerAccess.findUniqueOrThrow({ where: { membershipId: member.id } });
    expect(enrolled.invitationHash).toBeNull();
    expect(enrolled.deviceHash).toBe(hashToken(device));
    expect(enrolled.pinHash).toMatch(/^\$argon2id\$/);
    await expect(activateWorkerAccess(token, "3491")).rejects.toMatchObject({
      code: "WORKER_INVITE_INVALID",
    });
    await expect(signInWorker(device, "1119")).rejects.toMatchObject({ code: "WORKER_PIN_INVALID" });
    await expect(signInWorker(device, "0381")).resolves.toHaveProperty("token");
  });

  it("limite les tentatives et rejette un lien expiré", async () => {
    const { ownerCtx } = await createOrganization();
    const { url, membershipId } = await createWorkerAccess(ownerCtx, "Ouvrier PIN");
    await db.workerAccess.update({ where: { membershipId }, data: { invitationUntil: new Date(0) } });
    await expect(activateWorkerAccess(tokenOf(url), "1234")).rejects.toMatchObject({
      code: "WORKER_INVITE_INVALID",
    });
    const reset = await resetWorkerAccess(ownerCtx, membershipId);
    const { device } = await activateWorkerAccess(tokenOf(reset.url), "1234");
    for (let i = 0; i < 5; i++)
      await expect(signInWorker(device, "9876")).rejects.toMatchObject({ code: "WORKER_PIN_INVALID" });
    await expect(signInWorker(device, "1234")).rejects.toMatchObject({ code: "WORKER_PIN_LIMIT" });
  });

  it("bloque les autres entreprises, la promotion et l’accès après une réinitialisation ou un retrait", async () => {
    const { ownerCtx } = await createOrganization();
    const { ownerCtx: otherOrg } = await createOrganization("Autre entreprise");
    const { ctx: office } = await addMember(ownerCtx.organizationId, "OFFICE");
    await expect(createWorkerAccess(office, "Non autorisé")).rejects.toMatchObject({ code: "FORBIDDEN" });
    const { url, membershipId } = await createWorkerAccess(ownerCtx, "Ouvrier PIN");
    await expect(resetWorkerAccess(otherOrg, membershipId)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(changeMemberRole(ownerCtx, membershipId, "OWNER")).rejects.toThrow("compte bureau");
    const first = await activateWorkerAccess(tokenOf(url), "1234");
    const reset = await resetWorkerAccess(ownerCtx, membershipId);
    await expect(resolveSession(first.session.token)).resolves.toBeNull();
    await expect(signInWorker(first.device, "1234")).rejects.toMatchObject({ code: "WORKER_DEVICE_INVALID" });
    const next = await activateWorkerAccess(tokenOf(reset.url), "0987");
    await removeMember(ownerCtx, membershipId);
    await expect(resolveSession(next.session.token)).resolves.toBeNull();
    await expect(signInWorker(next.device, "0987")).rejects.toMatchObject({ code: "WORKER_DEVICE_INVALID" });
  });

  it("ne consomme qu'une fois un lien activé simultanément", async () => {
    const { ownerCtx } = await createOrganization();
    const { url } = await createWorkerAccess(ownerCtx, "Ouvrier PIN");
    const token = tokenOf(url);
    const results = await Promise.allSettled([
      activateWorkerAccess(token, "1234"),
      activateWorkerAccess(token, "4321"),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find((r) => r.status === "rejected")).toMatchObject({
      reason: { code: "WORKER_INVITE_INVALID" },
    });
    expect(await db.session.count()).toBe(1);
  });
});
