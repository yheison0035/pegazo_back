-- Marketplace del café: roles de marca. Van en su propia migración porque un
-- valor nuevo de un enum no se puede usar en la misma transacción que lo crea.
-- Aditivo e idempotente: ADD VALUE IF NOT EXISTS (no toca los roles actuales).
ALTER TYPE "Role" ADD VALUE IF NOT EXISTS 'MARCA_ALIADA';
ALTER TYPE "Role" ADD VALUE IF NOT EXISTS 'OPERADOR_MARCA';
