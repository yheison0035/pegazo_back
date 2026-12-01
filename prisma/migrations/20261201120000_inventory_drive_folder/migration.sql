-- Carpeta de Google Drive por producto (subir fotos/videos). Aditivo/idempotente.
ALTER TABLE "Inventory" ADD COLUMN IF NOT EXISTS "driveFolderId" TEXT;
ALTER TABLE "Inventory" ADD COLUMN IF NOT EXISTS "driveFolderUrl" TEXT;
