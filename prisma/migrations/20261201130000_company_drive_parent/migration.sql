-- Carpeta padre de Drive por empresa (auto-crear carpeta de producto). Aditivo.
ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "driveParentFolderId" TEXT;
