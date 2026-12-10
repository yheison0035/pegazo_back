-- Marketplace del café: registra el tipo de negocio CAFE_MARKETPLACE en el
-- catálogo editable (BusinessTypeConfig). NO se agrega al enum BusinessType: así
-- no entra en la semilla automática ni en el registro público.
-- Idempotente: si la fila ya existe (o la plataforma ya la editó), no la toca.
INSERT INTO "BusinessTypeConfig" (
  "type", "label", "modules", "roles", "defaults", "storefront", "active", "updatedAt"
)
VALUES (
  'CAFE_MARKETPLACE',
  'Marketplace de café',
  ARRAY['locals', 'users', 'categories', 'inventory', 'customers', 'statistics', 'cafe_marketplace']::TEXT[],
  ARRAY['MARCA_ALIADA', 'OPERADOR_MARCA']::TEXT[],
  '{"requireCashOpen": false, "loyaltyEnabled": false}'::JSONB,
  '{"template": "cafe-origen", "publicSignup": false}'::JSONB,
  true,
  CURRENT_TIMESTAMP
)
ON CONFLICT ("type") DO NOTHING;
