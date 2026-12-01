-- CreateEnum
CREATE TYPE "otp_request_status" AS ENUM ('PENDING_SEND', 'ACTIVE', 'EXHAUSTED');

-- CreateEnum
CREATE TYPE "auth_provider" AS ENUM ('PHONE', 'EMAIL', 'GOOGLE');

-- AlterTable
ALTER TABLE "users" ALTER COLUMN "email" DROP NOT NULL;

-- CreateTable
CREATE TABLE "otp_requests" (
    "id" UUID NOT NULL,
    "channel" VARCHAR(10) NOT NULL,
    "destination" VARCHAR(320) NOT NULL,
    "code_digest" TEXT NOT NULL,
    "status" "otp_request_status" NOT NULL DEFAULT 'PENDING_SEND',
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "otp_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "auth_identities" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "provider" "auth_provider" NOT NULL,
    "provider_identifier" VARCHAR(320) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "auth_identities_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "otp_requests_destination_channel_idx" ON "otp_requests"("destination", "channel");

-- CreateIndex
CREATE INDEX "otp_requests_expires_at_idx" ON "otp_requests"("expires_at");

-- CreateIndex
CREATE INDEX "auth_identities_user_id_idx" ON "auth_identities"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "auth_identities_provider_provider_identifier_key" ON "auth_identities"("provider", "provider_identifier");

-- AddForeignKey
ALTER TABLE "auth_identities" ADD CONSTRAINT "auth_identities_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
