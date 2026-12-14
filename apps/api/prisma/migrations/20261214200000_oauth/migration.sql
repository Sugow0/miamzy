-- Écran d'autorisation (bloc 2, étape 12, D41 et D42). Migration additive : trois
-- tables neuves, rien n'est modifié ni supprimé. SQL produit par
-- `prisma migrate diff` (lecture seule) plutôt que `migrate dev`, qui peut
-- réinitialiser la base ; les CHECK sont ajoutés à la main à la fin.

-- CreateTable
CREATE TABLE "oauth_clients" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "name" TEXT NOT NULL,
    "redirect_uri" TEXT NOT NULL,
    "secret_hash" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "oauth_clients_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "oauth_grants" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "user_id" UUID NOT NULL,
    "client_id" UUID NOT NULL,
    "scope" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(3),

    CONSTRAINT "oauth_grants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "oauth_codes" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "code_hash" TEXT NOT NULL,
    "grant_id" UUID NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "used_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "oauth_codes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "oauth_grants_user_id_id_idx" ON "oauth_grants"("user_id", "id" DESC);

-- CreateIndex
CREATE INDEX "oauth_grants_client_id_idx" ON "oauth_grants"("client_id");

-- CreateIndex
CREATE UNIQUE INDEX "oauth_codes_code_hash_key" ON "oauth_codes"("code_hash");

-- CreateIndex
CREATE INDEX "oauth_codes_grant_id_idx" ON "oauth_codes"("grant_id");

-- AddForeignKey
ALTER TABLE "oauth_grants" ADD CONSTRAINT "oauth_grants_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "oauth_grants" ADD CONSTRAINT "oauth_grants_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "oauth_clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "oauth_codes" ADD CONSTRAINT "oauth_codes_grant_id_fkey" FOREIGN KEY ("grant_id") REFERENCES "oauth_grants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Écrit à la main : Prisma ne modélise pas les CHECK (db:drift les ignore).
-- Le nom est affiché au client sur la page d'autorisation : au moins un caractère
-- visible, 100 au plus (même règle que `partners_name_not_blank`).
ALTER TABLE "oauth_clients" ADD CONSTRAINT "oauth_clients_name_not_blank" CHECK ("name" ~ '\S' AND char_length("name") <= 100);
-- Une adresse de retour web, sans fragment (RFC 6749, 3.1.2) ; le script
-- d'enregistrement exige en plus https hors de localhost.
ALTER TABLE "oauth_clients" ADD CONSTRAINT "oauth_clients_redirect_uri_web" CHECK ("redirect_uri" ~ '^https?://' AND position('#' in "redirect_uri") = 0 AND char_length("redirect_uri") <= 2048);
-- Une seule portée existe aujourd'hui ; une autre demande une migration, pas une faute de frappe.
ALTER TABLE "oauth_grants" ADD CONSTRAINT "oauth_grants_scope_known" CHECK ("scope" IN ('orders:read'));
-- Un retrait ne peut pas précéder l'accord.
ALTER TABLE "oauth_grants" ADD CONSTRAINT "oauth_grants_revoked_after_created" CHECK ("revoked_at" IS NULL OR "revoked_at" >= "created_at");
-- Un code expire après sa création, et ne sert pas avant d'exister.
ALTER TABLE "oauth_codes" ADD CONSTRAINT "oauth_codes_expires_after_created" CHECK ("expires_at" > "created_at");
ALTER TABLE "oauth_codes" ADD CONSTRAINT "oauth_codes_used_after_created" CHECK ("used_at" IS NULL OR "used_at" >= "created_at");
