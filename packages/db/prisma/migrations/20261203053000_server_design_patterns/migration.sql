-- CreateEnum
CREATE TYPE "SagaState" AS ENUM ('RUNNING', 'COMPLETED', 'COMPENSATING', 'COMPENSATED', 'FAILED');

-- CreateTable
CREATE TABLE "OutboxEvent" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "aggregateType" TEXT NOT NULL,
    "aggregateId" TEXT NOT NULL,
    "actorId" TEXT,
    "payload" JSONB NOT NULL,
    "traceparent" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "publishedAt" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3),
    "lastError" TEXT,
    "deadAt" TIMESTAMP(3),

    CONSTRAINT "OutboxEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProcessedMessage" (
    "consumer" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProcessedMessage_pkey" PRIMARY KEY ("consumer","messageId")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "actorId" TEXT,
    "action" TEXT NOT NULL,
    "resourceType" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "metadata" JSONB NOT NULL,
    "traceId" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IncidentStat" (
    "organizationId" TEXT NOT NULL,
    "dimension" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IncidentStat_pkey" PRIMARY KEY ("organizationId","dimension","key")
);

-- CreateTable
CREATE TABLE "SagaInstance" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "state" "SagaState" NOT NULL DEFAULT 'RUNNING',
    "step" INTEGER NOT NULL DEFAULT 0,
    "params" JSONB NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SagaInstance_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OutboxEvent_publishedAt_deadAt_nextAttemptAt_occurredAt_idx" ON "OutboxEvent"("publishedAt", "deadAt", "nextAttemptAt", "occurredAt");

-- CreateIndex
CREATE INDEX "OutboxEvent_aggregateType_aggregateId_occurredAt_idx" ON "OutboxEvent"("aggregateType", "aggregateId", "occurredAt");

-- CreateIndex
CREATE INDEX "ProcessedMessage_processedAt_idx" ON "ProcessedMessage"("processedAt");

-- CreateIndex
CREATE INDEX "AuditLog_organizationId_occurredAt_idx" ON "AuditLog"("organizationId", "occurredAt" DESC);

-- CreateIndex
CREATE INDEX "AuditLog_resourceType_resourceId_occurredAt_idx" ON "AuditLog"("resourceType", "resourceId", "occurredAt");

-- CreateIndex
CREATE INDEX "SagaInstance_state_updatedAt_idx" ON "SagaInstance"("state", "updatedAt");

-- CreateIndex
CREATE INDEX "Incident_organizationId_updatedAt_id_idx" ON "Incident"("organizationId", "updatedAt" DESC, "id");

-- CreateIndex
CREATE INDEX "Incident_organizationId_createdAt_id_idx" ON "Incident"("organizationId", "createdAt" DESC, "id");

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IncidentStat" ADD CONSTRAINT "IncidentStat_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill the dashboard read model from the incidents that already exist, so
-- the counters are right from the first event the stats consumer applies.
INSERT INTO "IncidentStat" ("organizationId", "dimension", "key", "count", "updatedAt")
SELECT "organizationId", 'status', "status"::text, COUNT(*)::integer, CURRENT_TIMESTAMP
FROM "Incident"
GROUP BY "organizationId", "status";

INSERT INTO "IncidentStat" ("organizationId", "dimension", "key", "count", "updatedAt")
SELECT "organizationId", 'active_severity', "severity"::text, COUNT(*)::integer, CURRENT_TIMESTAMP
FROM "Incident"
WHERE "status" <> 'RESOLVED'
GROUP BY "organizationId", "severity";
