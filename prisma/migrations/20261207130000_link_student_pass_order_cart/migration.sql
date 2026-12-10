ALTER TABLE "StudentPassFlow" ADD COLUMN "orderCartHash" TEXT;
CREATE INDEX "StudentPassFlow_shop_orderCartHash_idx" ON "StudentPassFlow"("shop", "orderCartHash");
