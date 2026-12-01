-- CreateEnum
CREATE TYPE "user_type" AS ENUM ('CUSTOMER', 'ADMIN');

-- CreateEnum
CREATE TYPE "newsletter_subscription_status" AS ENUM ('ACTIVE', 'PAUSED', 'UNSUBSCRIBED');

-- CreateEnum
CREATE TYPE "newsletter_criterion_status" AS ENUM ('ENABLED', 'DISABLED');

-- CreateEnum
CREATE TYPE "newsletter_run_status" AS ENUM ('PROCESSING', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "newsletter_email_job_status" AS ENUM ('QUEUED', 'PROCESSING', 'SENT', 'SKIPPED', 'FAILED');

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "email_verified_at" TIMESTAMPTZ(3),
ADD COLUMN     "is_email_verified" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "user_type" "user_type" NOT NULL DEFAULT 'CUSTOMER';

-- CreateTable
CREATE TABLE "email_verification_tokens" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "used_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "email_verification_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "newsletter_subscriptions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "status" "newsletter_subscription_status" NOT NULL DEFAULT 'ACTIVE',
    "interval_days" INTEGER NOT NULL DEFAULT 7,
    "timezone" VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata',
    "consented_at" TIMESTAMPTZ(3) NOT NULL,
    "consent_text_version" VARCHAR(32) NOT NULL DEFAULT 'v1.0',
    "consent_source" VARCHAR(64) NOT NULL DEFAULT 'web_subscription',
    "consent_ip_address" VARCHAR(45),
    "next_run_at" TIMESTAMPTZ(3),
    "last_run_at" TIMESTAMPTZ(3),
    "lease_until_at" TIMESTAMPTZ(3),
    "unsubscribe_token_version" INTEGER NOT NULL DEFAULT 1,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "newsletter_subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "newsletter_criteria" (
    "id" UUID NOT NULL,
    "subscription_id" UUID NOT NULL,
    "filters" JSONB NOT NULL,
    "status" "newsletter_criterion_status" NOT NULL DEFAULT 'ENABLED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "newsletter_criteria_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "newsletter_runs" (
    "id" UUID NOT NULL,
    "subscription_id" UUID NOT NULL,
    "period_start" TIMESTAMPTZ(3) NOT NULL,
    "status" "newsletter_run_status" NOT NULL DEFAULT 'PROCESSING',
    "matched_count" INTEGER NOT NULL DEFAULT 0,
    "selected_count" INTEGER NOT NULL DEFAULT 0,
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ(3),
    "error" TEXT,

    CONSTRAINT "newsletter_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "newsletter_email_jobs" (
    "id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "subscription_id" UUID NOT NULL,
    "status" "newsletter_email_job_status" NOT NULL DEFAULT 'QUEUED',
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "provider_message_id" TEXT,
    "error_message" TEXT,
    "payload" JSONB,
    "processed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "newsletter_email_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "newsletter_deliveries" (
    "id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "subscription_id" UUID NOT NULL,
    "property_id" VARCHAR(36) NOT NULL,
    "property_version" INTEGER NOT NULL DEFAULT 1,
    "reserve_price" DECIMAL(18,2),
    "auction_starts_at" TIMESTAMPTZ(3),
    "content_fingerprint" VARCHAR(64) NOT NULL,
    "sent_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "provider_message_id" TEXT,

    CONSTRAINT "newsletter_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "email_verification_tokens_token_hash_key" ON "email_verification_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "email_verification_tokens_user_id_idx" ON "email_verification_tokens"("user_id");

-- CreateIndex
CREATE INDEX "email_verification_tokens_expires_at_idx" ON "email_verification_tokens"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "newsletter_subscriptions_user_id_key" ON "newsletter_subscriptions"("user_id");

-- CreateIndex
CREATE INDEX "newsletter_subscriptions_status_next_run_at_idx" ON "newsletter_subscriptions"("status", "next_run_at");

-- CreateIndex
CREATE INDEX "newsletter_subscriptions_lease_until_at_idx" ON "newsletter_subscriptions"("lease_until_at");

-- CreateIndex
CREATE INDEX "newsletter_criteria_subscription_id_status_idx" ON "newsletter_criteria"("subscription_id", "status");

-- CreateIndex
CREATE INDEX "newsletter_runs_status_started_at_idx" ON "newsletter_runs"("status", "started_at");

-- CreateIndex
CREATE UNIQUE INDEX "newsletter_runs_subscription_id_period_start_key" ON "newsletter_runs"("subscription_id", "period_start");

-- CreateIndex
CREATE UNIQUE INDEX "newsletter_email_jobs_run_id_key" ON "newsletter_email_jobs"("run_id");

-- CreateIndex
CREATE INDEX "newsletter_email_jobs_status_created_at_idx" ON "newsletter_email_jobs"("status", "created_at");

-- CreateIndex
CREATE INDEX "newsletter_deliveries_run_id_idx" ON "newsletter_deliveries"("run_id");

-- CreateIndex
CREATE INDEX "newsletter_deliveries_subscription_id_property_id_sent_at_idx" ON "newsletter_deliveries"("subscription_id", "property_id", "sent_at");

-- AddForeignKey
ALTER TABLE "email_verification_tokens" ADD CONSTRAINT "email_verification_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "newsletter_subscriptions" ADD CONSTRAINT "newsletter_subscriptions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "newsletter_criteria" ADD CONSTRAINT "newsletter_criteria_subscription_id_fkey" FOREIGN KEY ("subscription_id") REFERENCES "newsletter_subscriptions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "newsletter_runs" ADD CONSTRAINT "newsletter_runs_subscription_id_fkey" FOREIGN KEY ("subscription_id") REFERENCES "newsletter_subscriptions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "newsletter_email_jobs" ADD CONSTRAINT "newsletter_email_jobs_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "newsletter_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "newsletter_email_jobs" ADD CONSTRAINT "newsletter_email_jobs_subscription_id_fkey" FOREIGN KEY ("subscription_id") REFERENCES "newsletter_subscriptions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "newsletter_deliveries" ADD CONSTRAINT "newsletter_deliveries_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "newsletter_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "newsletter_deliveries" ADD CONSTRAINT "newsletter_deliveries_subscription_id_fkey" FOREIGN KEY ("subscription_id") REFERENCES "newsletter_subscriptions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
