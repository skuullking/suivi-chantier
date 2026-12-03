ALTER TABLE "User" ALTER COLUMN "email" DROP NOT NULL;
ALTER TABLE "Session" ADD COLUMN "workerPin" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "WorkerAccess" (
  "membershipId" TEXT PRIMARY KEY,
  "invitationHash" TEXT,
  "invitationUntil" TIMESTAMP(3),
  "deviceHash" TEXT,
  "pinHash" TEXT,
  CONSTRAINT "WorkerAccess_membershipId_fkey" FOREIGN KEY ("membershipId")
    REFERENCES "Membership"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "WorkerAccess_invitationHash_key" ON "WorkerAccess"("invitationHash");
CREATE UNIQUE INDEX "WorkerAccess_deviceHash_key" ON "WorkerAccess"("deviceHash");
