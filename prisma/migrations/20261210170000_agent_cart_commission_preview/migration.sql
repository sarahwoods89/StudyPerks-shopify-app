CREATE TABLE "AgentStudentCart" (
  "id" TEXT PRIMARY KEY,
  "shop" TEXT NOT NULL,
  "requestId" TEXT NOT NULL,
  "requestHash" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "identityHash" TEXT NOT NULL,
  "purchaseReference" TEXT NOT NULL,
  "orderCartHash" TEXT,
  "privateCart" TEXT,
  "quote" JSONB,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "approvedAt" TIMESTAMP(3),
  "revokedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "AgentStudentCart_purchaseReference_key" ON "AgentStudentCart"("purchaseReference");
CREATE UNIQUE INDEX "AgentStudentCart_shop_requestId_key" ON "AgentStudentCart"("shop", "requestId");
CREATE UNIQUE INDEX "AgentStudentCart_shop_orderCartHash_key" ON "AgentStudentCart"("shop", "orderCartHash");
CREATE INDEX "AgentStudentCart_revokedAt_expiresAt_idx" ON "AgentStudentCart"("revokedAt", "expiresAt");

CREATE TABLE "CommissionOrder" (
  "shop" TEXT NOT NULL,
  "orderId" TEXT NOT NULL,
  "mechanism" TEXT NOT NULL,
  "source" TEXT,
  "reference" TEXT,
  "cartAttribution" TEXT,
  "currencyCode" TEXT NOT NULL,
  "baseMinor" BIGINT NOT NULL,
  "commissionMinor" BIGINT NOT NULL,
  "status" TEXT NOT NULL,
  "observedAt" TIMESTAMP(3) NOT NULL,
  "shopifyUpdatedAt" TIMESTAMP(3) NOT NULL,
  PRIMARY KEY ("shop", "orderId")
);
CREATE UNIQUE INDEX "CommissionOrder_shop_cartAttribution_key" ON "CommissionOrder"("shop", "cartAttribution");
