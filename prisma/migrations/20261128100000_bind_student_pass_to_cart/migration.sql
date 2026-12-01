ALTER TABLE "StudentPassFlow"
    ADD COLUMN "cartHash" TEXT,
    ADD COLUMN "popup" BOOLEAN NOT NULL DEFAULT false;
