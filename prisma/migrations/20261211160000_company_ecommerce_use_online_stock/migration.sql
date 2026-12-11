-- Interruptor global por empresa de la cantidad que usa la TIENDA ONLINE.
--  - true  => respeta la "Cantidad tienda online" de cada producto
--             (Inventory.onlineStock / variante); si no tiene, cae al stock real.
--  - false => ignora ese cubo y usa el STOCK REAL de bodega para todos
--             (mostrar, vender y descontar).
-- Default true = comportamiento histórico (honra el cubo cuando está fijado).
ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "ecommerceUseOnlineStock" BOOLEAN NOT NULL DEFAULT true;
