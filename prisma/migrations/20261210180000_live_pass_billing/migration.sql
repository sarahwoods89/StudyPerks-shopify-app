ALTER TABLE "AgentStudentCart" ADD COLUMN "billingTest" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "AffiliateTransaction"
  ADD COLUMN "commissionBase" DOUBLE PRECISION,
  ADD COLUMN "commissionDue" DOUBLE PRECISION,
  ADD COLUMN "billingExcluded" BOOLEAN NOT NULL DEFAULT false;
