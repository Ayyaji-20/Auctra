-- CreateEnum
CREATE TYPE "user_property_selection_type" AS ENUM ('WATCHLIST');

-- CreateTable
CREATE TABLE "user_property_selections" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "property_id" UUID NOT NULL,
    "selection_type" "user_property_selection_type" NOT NULL,
    "added_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_property_selections_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "user_property_selections_user_id_selection_type_added_at_idx" ON "user_property_selections"("user_id", "selection_type", "added_at" DESC);

-- CreateIndex
CREATE INDEX "user_property_selections_property_id_idx" ON "user_property_selections"("property_id");

-- CreateIndex
CREATE UNIQUE INDEX "user_property_selections_user_id_selection_type_property_id_key" ON "user_property_selections"("user_id", "selection_type", "property_id");

-- AddForeignKey
ALTER TABLE "user_property_selections" ADD CONSTRAINT "user_property_selections_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_property_selections" ADD CONSTRAINT "user_property_selections_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "properties"("id") ON DELETE CASCADE ON UPDATE CASCADE;
