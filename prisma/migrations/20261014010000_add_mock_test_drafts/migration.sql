CREATE TYPE "MockTestStatus" AS ENUM ('DRAFT', 'ARCHIVED');

CREATE TABLE "MockTest" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "entryType" "EntryType" NOT NULL,
    "durationMinutes" INTEGER NOT NULL,
    "status" "MockTestStatus" NOT NULL DEFAULT 'DRAFT',
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MockTest_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "MockTestPart" (
    "id" TEXT NOT NULL,
    "mockTestId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "skill" "TaskType" NOT NULL,
    "order" INTEGER NOT NULL,
    CONSTRAINT "MockTestPart_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "MockTest_status_entryType_idx" ON "MockTest"("status", "entryType");
CREATE INDEX "MockTest_createdById_idx" ON "MockTest"("createdById");
CREATE UNIQUE INDEX "MockTestPart_mockTestId_skill_key" ON "MockTestPart"("mockTestId", "skill");
CREATE INDEX "MockTestPart_taskId_idx" ON "MockTestPart"("taskId");

ALTER TABLE "MockTest" ADD CONSTRAINT "MockTest_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MockTestPart" ADD CONSTRAINT "MockTestPart_mockTestId_fkey" FOREIGN KEY ("mockTestId") REFERENCES "MockTest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MockTestPart" ADD CONSTRAINT "MockTestPart_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
