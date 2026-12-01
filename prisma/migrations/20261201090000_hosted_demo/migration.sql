-- Dedicated fictitious workspace for exercising the three hosted role flows.
INSERT INTO "Organization" ("id", "slug", "name", "updatedAt", "onboardingDismissed", "siteCounter")
VALUES ('hosted-demo-org', 'chantierlink-demo', 'ChantierLink Démo', NOW(), TRUE, 1);

INSERT INTO "User" ("id", "email", "name", "passwordHash", "updatedAt")
VALUES
  ('hosted-demo-owner', 'patron@chantierlink.example', 'Patron Démo', '$argon2id$v=19$m=19456,t=2,p=1$p49gDALIbUAfQo13f1CcUA$qy93EqNw7qnsXUiSTLbykV6os3q9bQSOqRi57HcdG9Q', NOW()),
  ('hosted-demo-worker', 'ouvrier@chantierlink.example', 'Ouvrier Démo', '$argon2id$v=19$m=19456,t=2,p=1$TYqz+v4BpvCe6t5BegkKHw$Pg0aYkUixx7ENsyM1BJsU8e3bQcExHRybiczfOuWmhI', NOW());

INSERT INTO "Membership" ("id", "organizationId", "userId", "role")
VALUES
  ('hosted-demo-owner-member', 'hosted-demo-org', 'hosted-demo-owner', 'OWNER'),
  ('hosted-demo-worker-member', 'hosted-demo-org', 'hosted-demo-worker', 'WORKER');

INSERT INTO "Client" ("id", "organizationId", "name", "emails", "phones", "addresses", "tags", "updatedAt")
VALUES ('hosted-demo-client', 'hosted-demo-org', 'Client Démo', ARRAY[]::TEXT[], ARRAY[]::TEXT[], ARRAY[]::TEXT[], ARRAY[]::TEXT[], NOW());

INSERT INTO "Site" ("id", "organizationId", "clientId", "code", "title", "address", "status", "progress", "plannedEnd", "instructions", "updatedAt")
VALUES ('hosted-demo-site', 'hosted-demo-org', 'hosted-demo-client', 'DEMO-1', 'Rénovation de la maison témoin', 'Adresse fictive', 'IN_PROGRESS', 33, CURRENT_DATE + 30, 'Contrôler la pose avant les finitions.', NOW());

INSERT INTO "SiteMember" ("id", "organizationId", "siteId", "userId")
VALUES ('hosted-demo-site-member', 'hosted-demo-org', 'hosted-demo-site', 'hosted-demo-worker');

INSERT INTO "SiteStep" ("id", "organizationId", "siteId", "title", "order", "status", "updatedAt")
VALUES
  ('hosted-demo-step-1', 'hosted-demo-org', 'hosted-demo-site', 'Préparation', 1, 'DONE', NOW()),
  ('hosted-demo-step-2', 'hosted-demo-org', 'hosted-demo-site', 'Pose', 2, 'IN_PROGRESS', NOW()),
  ('hosted-demo-step-3', 'hosted-demo-org', 'hosted-demo-site', 'Finitions', 3, 'TODO', NOW());

INSERT INTO "Assignment" ("id", "organizationId", "siteId", "stepId", "userId", "date", "startTime", "updatedAt")
VALUES ('hosted-demo-assignment', 'hosted-demo-org', 'hosted-demo-site', 'hosted-demo-step-2', 'hosted-demo-worker', (NOW() AT TIME ZONE 'Europe/Paris')::DATE, '08:00', NOW());

INSERT INTO "ClientPortalLink" ("id", "organizationId", "siteId", "tokenHash", "createdById")
VALUES ('hosted-demo-portal', 'hosted-demo-org', 'hosted-demo-site', '61340e36dfd1c102ee66dc6af3cdd0b678d64008b5088b255fb35a94c30f4f88', 'hosted-demo-owner');
