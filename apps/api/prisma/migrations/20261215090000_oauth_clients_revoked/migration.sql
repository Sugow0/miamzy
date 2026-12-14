-- Revue de la PR #27 (D42) : désactiver une application (`bun run oauth:revoke`).
-- Additive : la migration `oauth` est déjà appliquée à la base de développement
-- (somme de contrôle), on ne la touche pas. Colonne nulle = application active.
-- La première ligne vient de `prisma migrate diff` ; le CHECK est écrit à la main
-- (Prisma ne modélise pas les CHECK), sur le modèle de `oauth_grants`.

-- AlterTable
ALTER TABLE "oauth_clients" ADD COLUMN     "revoked_at" TIMESTAMPTZ(3);

-- Une désactivation ne précède pas l'enregistrement.
ALTER TABLE "oauth_clients" ADD CONSTRAINT "oauth_clients_revoked_after_created" CHECK ("revoked_at" IS NULL OR "revoked_at" >= "created_at");
