-- CreateEnum
CREATE TYPE "user_role" AS ENUM ('client', 'courier', 'admin');

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "role" "user_role" NOT NULL DEFAULT 'client';

