-- Partenaires en lecture seule (bloc 2, étape 10, D37 à D39). Migration additive :
-- une table neuve, rien n'est modifié ni supprimé. SQL produit par
-- `prisma migrate diff` (lecture seule) plutôt que `migrate dev`, qui peut
-- réinitialiser la base ; les CHECK sont ajoutés à la main à la fin.

-- CreateTable
CREATE TABLE "partners" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "name" TEXT NOT NULL,
    "restaurant_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(3),

    CONSTRAINT "partners_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "partners_restaurant_id_idx" ON "partners"("restaurant_id");

-- AddForeignKey
ALTER TABLE "partners" ADD CONSTRAINT "partners_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Écrit à la main : Prisma ne modélise pas les CHECK (db:drift les ignore).
-- Un nom vide ou fait d'espaces ne dirait pas à qui on a donné l'accès.
ALTER TABLE "partners" ADD CONSTRAINT "partners_name_not_blank" CHECK (length(btrim("name")) BETWEEN 1 AND 100);
-- Une révocation ne peut pas précéder la création.
ALTER TABLE "partners" ADD CONSTRAINT "partners_revoked_after_created" CHECK ("revoked_at" IS NULL OR "revoked_at" >= "created_at");
