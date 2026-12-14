-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "courier_id" UUID;

-- CreateIndex
CREATE INDEX "orders_courier_id_id_idx" ON "orders"("courier_id", "id" DESC);

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_courier_id_fkey" FOREIGN KEY ("courier_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

