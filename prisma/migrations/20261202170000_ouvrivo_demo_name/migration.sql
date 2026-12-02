-- Update the built-in demo label without changing IDs, users or existing customer labels.
UPDATE "Organization"
SET "name" = 'Ouvrivo Démo', "updatedAt" = CURRENT_TIMESTAMP
WHERE "id" = 'hosted-demo-org' AND "name" = 'ChantierLink Démo';
