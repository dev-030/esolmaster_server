-- Automatic marking for writing and speaking mock-test responses.

ALTER TABLE "MockTestResponse" ADD COLUMN "transcript" TEXT;
ALTER TABLE "MockTestResponse" ADD COLUMN "aiScore" INTEGER;
ALTER TABLE "MockTestResponse" ADD COLUMN "aiFeedback" TEXT;
ALTER TABLE "MockTestResponse" ADD COLUMN "aiCriteria" JSONB;
ALTER TABLE "MockTestResponse" ADD COLUMN "autoMarkedAt" TIMESTAMP(3);
