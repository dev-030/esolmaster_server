-- Mock test builder: section-based tests with reading/listening activities and
-- inline writing/speaking sections, plus learner attempts and responses.

ALTER TYPE "MockTestStatus" ADD VALUE IF NOT EXISTS 'PUBLISHED';

ALTER TABLE "MockTest" ADD COLUMN "awardingBody" "AwardingBody";
ALTER TABLE "MockTest" ADD COLUMN "passMark" INTEGER;

DROP TABLE "MockTestPart";

CREATE TABLE "MockTestSection" (
    "id" TEXT NOT NULL,
    "mockTestId" TEXT NOT NULL,
    "skill" "TaskType" NOT NULL,
    "order" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "instructions" TEXT,
    "timeLimit" INTEGER,
    "marks" INTEGER,
    "taskId" TEXT,
    "content" JSONB,
    CONSTRAINT "MockTestSection_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "MockTestSection_mockTestId_order_idx" ON "MockTestSection"("mockTestId", "order");
CREATE INDEX "MockTestSection_taskId_idx" ON "MockTestSection"("taskId");

ALTER TABLE "MockTestSection" ADD CONSTRAINT "MockTestSection_mockTestId_fkey"
    FOREIGN KEY ("mockTestId") REFERENCES "MockTest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MockTestSection" ADD CONSTRAINT "MockTestSection_taskId_fkey"
    FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "MockTestAttempt" (
    "id" TEXT NOT NULL,
    "mockTestId" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "status" "AttemptStatus" NOT NULL DEFAULT 'IN_PROGRESS',
    "score" INTEGER NOT NULL DEFAULT 0,
    "percentage" DOUBLE PRECISION,
    "isPassed" BOOLEAN NOT NULL DEFAULT false,
    "currentSectionIndex" INTEGER NOT NULL DEFAULT 0,
    "currentQuestionIndex" INTEGER NOT NULL DEFAULT 0,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MockTestAttempt_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "MockTestAttempt_studentId_mockTestId_key" ON "MockTestAttempt"("studentId", "mockTestId");
CREATE INDEX "MockTestAttempt_mockTestId_status_idx" ON "MockTestAttempt"("mockTestId", "status");

ALTER TABLE "MockTestAttempt" ADD CONSTRAINT "MockTestAttempt_mockTestId_fkey"
    FOREIGN KEY ("mockTestId") REFERENCES "MockTest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MockTestAttempt" ADD CONSTRAINT "MockTestAttempt_studentId_fkey"
    FOREIGN KEY ("studentId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "MockTestResponse" (
    "id" TEXT NOT NULL,
    "attemptId" TEXT NOT NULL,
    "sectionId" TEXT NOT NULL,
    "slotKey" TEXT NOT NULL,
    "questionId" TEXT,
    "answerData" JSONB NOT NULL,
    "isCorrect" BOOLEAN,
    "answeredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MockTestResponse_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "MockTestResponse_attemptId_slotKey_key" ON "MockTestResponse"("attemptId", "slotKey");
CREATE INDEX "MockTestResponse_attemptId_sectionId_idx" ON "MockTestResponse"("attemptId", "sectionId");
CREATE INDEX "MockTestResponse_questionId_idx" ON "MockTestResponse"("questionId");

ALTER TABLE "MockTestResponse" ADD CONSTRAINT "MockTestResponse_attemptId_fkey"
    FOREIGN KEY ("attemptId") REFERENCES "MockTestAttempt"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MockTestResponse" ADD CONSTRAINT "MockTestResponse_sectionId_fkey"
    FOREIGN KEY ("sectionId") REFERENCES "MockTestSection"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MockTestResponse" ADD CONSTRAINT "MockTestResponse_questionId_fkey"
    FOREIGN KEY ("questionId") REFERENCES "Question"("id") ON DELETE CASCADE ON UPDATE CASCADE;
