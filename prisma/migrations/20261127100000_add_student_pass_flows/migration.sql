CREATE TABLE "StudentPassFlow" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "origin" TEXT NOT NULL,
    "returnUrl" TEXT NOT NULL,
    "nonce" TEXT NOT NULL,
    "bindingHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "reference" TEXT,
    "subject" TEXT,
    "code" TEXT,
    CONSTRAINT "StudentPassFlow_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "StudentPassFlow_reference_key" ON "StudentPassFlow"("reference");
CREATE INDEX "StudentPassFlow_shop_expiresAt_idx" ON "StudentPassFlow"("shop", "expiresAt");
