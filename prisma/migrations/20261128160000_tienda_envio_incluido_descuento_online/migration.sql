-- Tienda online · envío incluido en el precio + descuento por pago en línea
-- (aditivo e idempotente):
--   - Company.onlinePaymentDiscountPercent: % de descuento al pagar en línea
--     (0 = sin descuento, no afecta tiendas ya activas).
--   - Sale.discountTotal: descuento aplicado al total del pedido (0 por defecto).
--   El flag "shippingIncluded" (ocultar envío) vive dentro del JSON storeShipping,
--   por lo que no requiere columna nueva.
--   ./node_modules/.bin/prisma db execute --file prisma/migrations/20261128160000_tienda_envio_incluido_descuento_online/migration.sql --schema prisma/schema.prisma
ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "onlinePaymentDiscountPercent" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Sale" ADD COLUMN IF NOT EXISTS "discountTotal" DOUBLE PRECISION NOT NULL DEFAULT 0;
