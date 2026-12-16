-- Mejoras del catálogo web configurables POR TIENDA (no afectan a otras).
-- checkoutMode: 'online' (Wompi, por defecto) | 'whatsapp' (cierre por chat).
-- hideWelcome: oculta la bienvenida del home. highlightCategories: resalta
-- categorías. Aditivo, con valores por defecto = comportamiento actual.
ALTER TABLE "WebsiteSetting"
  ADD COLUMN IF NOT EXISTS "checkoutMode" TEXT NOT NULL DEFAULT 'online',
  ADD COLUMN IF NOT EXISTS "hideWelcome" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "highlightCategories" BOOLEAN NOT NULL DEFAULT false;
