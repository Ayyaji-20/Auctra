CREATE TABLE "property_fingerprint_locks" (
    "fingerprint" CHAR(64) NOT NULL,
    "locked_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "property_fingerprint_locks_pkey" PRIMARY KEY ("fingerprint")
);
