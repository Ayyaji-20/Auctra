-- CreateTable
CREATE TABLE "auth_rate_limit_buckets" (
    "key" VARCHAR(255) NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "window_started_at" TIMESTAMPTZ(3) NOT NULL,
    "window_ends_at" TIMESTAMPTZ(3) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "auth_rate_limit_buckets_pkey" PRIMARY KEY ("key"),
    CONSTRAINT "auth_rate_limit_buckets_count_check" CHECK ("count" >= 0),
    CONSTRAINT "auth_rate_limit_buckets_window_check"
        CHECK ("window_started_at" < "window_ends_at" AND "window_ends_at" <= "expires_at")
);

CREATE INDEX "auth_rate_limit_buckets_expires_at_idx"
ON "auth_rate_limit_buckets"("expires_at");
