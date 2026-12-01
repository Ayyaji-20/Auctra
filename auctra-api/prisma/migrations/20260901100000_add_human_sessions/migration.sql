-- CreateEnum
CREATE TYPE "session_status" AS ENUM ('ACTIVE', 'REVOKED', 'EXPIRED');

-- CreateTable
CREATE TABLE "human_sessions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "refresh_token_hash" TEXT NOT NULL,
    "status" "session_status" NOT NULL DEFAULT 'ACTIVE',
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "rotated_from_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_used_at" TIMESTAMPTZ(3),
    "revoked_at" TIMESTAMPTZ(3),

    CONSTRAINT "human_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "human_sessions_refresh_token_hash_key" ON "human_sessions"("refresh_token_hash");

-- CreateIndex
CREATE INDEX "human_sessions_user_id_status_idx" ON "human_sessions"("user_id", "status");

-- CreateIndex
CREATE INDEX "human_sessions_expires_at_idx" ON "human_sessions"("expires_at");

-- AddForeignKey
ALTER TABLE "human_sessions" ADD CONSTRAINT "human_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "human_sessions" ADD CONSTRAINT "human_sessions_rotated_from_id_fkey" FOREIGN KEY ("rotated_from_id") REFERENCES "human_sessions"("id") ON DELETE SET NULL ON UPDATE CASCADE;
