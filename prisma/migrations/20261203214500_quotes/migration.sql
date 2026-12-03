-- CreateEnum
CREATE TYPE "QuoteStatus" AS ENUM ('DRAFT', 'SENT', 'SIGNED', 'REFUSED', 'EXPIRED');

-- CreateTable
CREATE TABLE "Quote" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "siteId" TEXT,
    "number" TEXT,
    "status" "QuoteStatus" NOT NULL DEFAULT 'DRAFT',
    "currentVersion" INTEGER NOT NULL DEFAULT 1,
    "lockVersion" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Quote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QuoteCounter" (
    "organizationId" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "lastNumber" INTEGER NOT NULL,

    CONSTRAINT "QuoteCounter_pkey" PRIMARY KEY ("organizationId","year")
);

-- CreateTable
CREATE TABLE "QuoteRevision" (
    "quoteId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "content" JSONB NOT NULL,
    "parties" JSONB,
    "sentAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "refusedAt" TIMESTAMP(3),
    "pdf" BYTEA,
    "pdfSha256" TEXT,
    "shareTokenHash" TEXT,
    "shareRevokedAt" TIMESTAMP(3),

    CONSTRAINT "QuoteRevision_pkey" PRIMARY KEY ("quoteId","version")
);

-- CreateTable
CREATE TABLE "QuoteSignature" (
    "quoteId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "signedAt" TIMESTAMP(3) NOT NULL,
    "signerName" TEXT NOT NULL,
    "signerIp" TEXT,
    "consentText" TEXT NOT NULL,
    "pdfSha256" TEXT NOT NULL,

    CONSTRAINT "QuoteSignature_pkey" PRIMARY KEY ("quoteId","version")
);

-- CreateIndex
CREATE INDEX "Quote_organizationId_updatedAt_id_idx" ON "Quote"("organizationId", "updatedAt", "id");

-- CreateIndex
CREATE INDEX "Quote_clientId_idx" ON "Quote"("clientId");

-- CreateIndex
CREATE INDEX "Quote_siteId_idx" ON "Quote"("siteId");

-- CreateIndex
CREATE UNIQUE INDEX "Quote_organizationId_number_key" ON "Quote"("organizationId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "QuoteRevision_shareTokenHash_key" ON "QuoteRevision"("shareTokenHash");

-- AddForeignKey
ALTER TABLE "Quote" ADD CONSTRAINT "Quote_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Quote" ADD CONSTRAINT "Quote_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Quote" ADD CONSTRAINT "Quote_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuoteCounter" ADD CONSTRAINT "QuoteCounter_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuoteRevision" ADD CONSTRAINT "QuoteRevision_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "Quote"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuoteSignature" ADD CONSTRAINT "QuoteSignature_quoteId_version_fkey" FOREIGN KEY ("quoteId", "version") REFERENCES "QuoteRevision"("quoteId", "version") ON DELETE CASCADE ON UPDATE CASCADE;


-- Freeze issued document content/parties and exact PDF across edits and share rotation.
CREATE FUNCTION quote_revision_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."sentAt" IS NOT NULL AND (
    NEW."quoteId" IS DISTINCT FROM OLD."quoteId" OR NEW."version" IS DISTINCT FROM OLD."version" OR
    NEW."content" IS DISTINCT FROM OLD."content" OR NEW."parties" IS DISTINCT FROM OLD."parties" OR
    NEW."sentAt" IS DISTINCT FROM OLD."sentAt" OR NEW."expiresAt" IS DISTINCT FROM OLD."expiresAt" OR
    NEW."pdf" IS DISTINCT FROM OLD."pdf" OR NEW."pdfSha256" IS DISTINCT FROM OLD."pdfSha256" OR
    (OLD."refusedAt" IS NOT NULL AND NEW."refusedAt" IS DISTINCT FROM OLD."refusedAt")
  ) THEN
    RAISE EXCEPTION 'Issued quote revision content is immutable' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER quote_revision_immutable BEFORE UPDATE ON "QuoteRevision"
FOR EACH ROW EXECUTE FUNCTION quote_revision_immutable();

ALTER TABLE "QuoteRevision" ADD CONSTRAINT "QuoteRevision_issuance_consistency" CHECK (
  ("sentAt" IS NULL AND "expiresAt" IS NULL AND "parties" IS NULL AND "pdf" IS NULL
    AND "pdfSha256" IS NULL AND "shareTokenHash" IS NULL AND "refusedAt" IS NULL)
  OR
  ("sentAt" IS NOT NULL AND "expiresAt" IS NOT NULL AND "expiresAt" > "sentAt" AND "parties" IS NOT NULL
    AND "pdf" IS NOT NULL AND "pdfSha256" IS NOT NULL AND "pdfSha256" ~ '^[0-9a-f]{64}$')
);

-- A signature is append-only, linked to the exact issued revision. GDPR deletes are distinct.
CREATE FUNCTION quote_signature_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'Quote signature evidence is immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM "QuoteRevision" WHERE "quoteId" = NEW."quoteId" AND "version" = NEW."version"
      AND "pdfSha256" = NEW."pdfSha256" AND "refusedAt" IS NULL AND "sentAt" <= NEW."signedAt"
      AND "expiresAt" > NEW."signedAt"
  ) THEN
    RAISE EXCEPTION 'Quote signature must match an issued, unexpired PDF' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER quote_signature_guard BEFORE INSERT OR UPDATE ON "QuoteSignature"
FOR EACH ROW EXECUTE FUNCTION quote_signature_guard();

-- Even a maintenance script cannot relate one tenant's quote to another tenant's customer/site.
CREATE FUNCTION quote_relations_same_tenant() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW."clientId" IS DISTINCT FROM OLD."clientId" OR NEW."organizationId" IS DISTINCT FROM OLD."organizationId" THEN
    IF NOT EXISTS (SELECT 1 FROM "Client" WHERE "id" = NEW."clientId" AND "organizationId" = NEW."organizationId") THEN
      RAISE EXCEPTION 'Quote client belongs to another organization' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW."siteId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "Site" WHERE "id" = NEW."siteId" AND "organizationId" = NEW."organizationId" AND "clientId" = NEW."clientId"
  ) THEN
    RAISE EXCEPTION 'Quote site belongs to another organization or client' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER quote_relations_same_tenant BEFORE INSERT OR UPDATE OF "organizationId", "clientId", "siteId" ON "Quote"
FOR EACH ROW EXECUTE FUNCTION quote_relations_same_tenant();

ALTER TABLE "Quote" ADD CONSTRAINT "Quote_positive_versions"
  CHECK ("currentVersion" > 0 AND "lockVersion" > 0);
ALTER TABLE "Quote" ADD CONSTRAINT "Quote_reference_format"
  CHECK ("number" IS NULL OR "number" ~ '^DEV-[0-9]{4}-[0-9]{4,10}$');
ALTER TABLE "QuoteCounter" ADD CONSTRAINT "QuoteCounter_positive_sequence" CHECK ("lastNumber" > 0);
ALTER TABLE "QuoteRevision" ADD CONSTRAINT "QuoteRevision_positive_version" CHECK ("version" > 0);
