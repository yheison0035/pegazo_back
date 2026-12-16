-- CreateEnum
CREATE TYPE "PlatformLeadStatus" AS ENUM ('NUEVO', 'EN_CURSO', 'CALIFICADO', 'PRUEBA', 'DEMO', 'NUEVO_TIPO', 'HUMANO', 'GANADO', 'PERDIDO');

-- CreateTable
CREATE TABLE "PlatformLead" (
    "id" SERIAL NOT NULL,
    "phone" TEXT NOT NULL,
    "name" TEXT,
    "city" TEXT,
    "businessTypeLabel" TEXT,
    "vertical" TEXT,
    "status" "PlatformLeadStatus" NOT NULL DEFAULT 'NUEVO',
    "escalated" BOOLEAN NOT NULL DEFAULT false,
    "escalationReason" TEXT,
    "step" TEXT NOT NULL DEFAULT 'ASK_BUSINESS',
    "profile" JSONB,
    "source" TEXT NOT NULL DEFAULT 'whatsapp',
    "notes" TEXT,
    "lastInboundAt" TIMESTAMP(3),
    "lastOutboundAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlatformLead_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlatformLeadMessage" (
    "id" SERIAL NOT NULL,
    "leadId" INTEGER NOT NULL,
    "direction" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "meta" JSONB,
    "providerMessageId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlatformLeadMessage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PlatformLead_phone_key" ON "PlatformLead"("phone");

-- CreateIndex
CREATE INDEX "PlatformLead_status_idx" ON "PlatformLead"("status");

-- CreateIndex
CREATE INDEX "PlatformLead_vertical_idx" ON "PlatformLead"("vertical");

-- CreateIndex
CREATE INDEX "PlatformLead_escalated_idx" ON "PlatformLead"("escalated");

-- CreateIndex
CREATE INDEX "PlatformLead_createdAt_idx" ON "PlatformLead"("createdAt");

-- CreateIndex
CREATE INDEX "PlatformLeadMessage_leadId_idx" ON "PlatformLeadMessage"("leadId");

-- CreateIndex
CREATE INDEX "PlatformLeadMessage_providerMessageId_idx" ON "PlatformLeadMessage"("providerMessageId");

-- AddForeignKey
ALTER TABLE "PlatformLeadMessage" ADD CONSTRAINT "PlatformLeadMessage_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "PlatformLead"("id") ON DELETE CASCADE ON UPDATE CASCADE;
