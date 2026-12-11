-- Paquete de diseño de la tienda (de pago; lo activa solo la plataforma).
ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "themePackage" TEXT NOT NULL DEFAULT 'default';
