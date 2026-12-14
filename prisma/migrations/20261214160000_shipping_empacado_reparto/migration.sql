-- Nuevos estados de envío para el seguimiento del pedido:
--   EMPACADO     (la tienda empacó, antes de entregar a la transportadora)
--   EN_REPARTO   (salió a entregar ese día, entre "en camino" y "entregado")
-- Se agregan con IF NOT EXISTS para que sea idempotente. ADD VALUE no usa el
-- valor en la misma transacción, así que es seguro.
ALTER TYPE "ShippingStatus" ADD VALUE IF NOT EXISTS 'EMPACADO';
ALTER TYPE "ShippingStatus" ADD VALUE IF NOT EXISTS 'EN_REPARTO';
