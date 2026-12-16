-- Archivado de prospectos: se guardan pero se ocultan del listado activo.
ALTER TABLE "PlatformLead" ADD COLUMN "archived" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX "PlatformLead_archived_idx" ON "PlatformLead"("archived");
