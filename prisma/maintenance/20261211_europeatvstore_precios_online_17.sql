-- ============================================================================
-- europeatvstore · Precio online + precio tachado de los 17 productos con foto
-- ----------------------------------------------------------------------------
-- Actualiza Inventory."onlinePrice" (precio de venta tienda online) y
-- Inventory."oldPrice" (precio anterior tachado) de los 17 productos que tienen
-- fotos cargadas. Precios de referencia tomados de LuegoPago/Mercado Libre
-- (ML => +30.000) y tachado = online x1,20, con el ajuste manual del dueño en
-- la hidrolavadora 96V (id 799 => 169.900 / 229.900).
--
-- Alcance: solo filas cuyo localId pertenece a la empresa europeatvstore.
-- Reversible: _bak_precios_online_20261211 guarda los valores anteriores.
-- No toca salePrice (precio tienda física) ni publishInEcommerce.
-- ============================================================================

-- 1) Backup de los valores actuales.
CREATE TABLE IF NOT EXISTS "_bak_precios_online_20261211" AS
SELECT id, name, "salePrice", "onlinePrice", "oldPrice"
FROM "Inventory"
WHERE id IN (404,407,3,800,799,383,683,1146,1141,1077,1152,1151,1148,1144,1082,149,145);

-- 2) Aplicar precios (online, tachado) por id, acotado a europeatvstore.
UPDATE "Inventory" AS i
SET "onlinePrice" = v.online,
    "oldPrice"    = v.oldp
FROM (VALUES
  (404,  128900, 154900),
  (407,  179900, 215900),
  (3,    279900, 335900),
  (800,  134900, 161900),
  (799,  169900, 229900),  -- ajuste manual del dueño
  (383,  79900,  95900),
  (683,  279900, 335900),
  (1146, 209900, 251900),
  (1141, 164900, 197900),
  (1077, 381900, 458900),
  (1152, 189900, 227900),
  (1151, 129900, 155900),
  (1148, 259900, 311900),
  (1144, 249900, 299900),
  (1082, 364900, 437900),
  (149,  87900,  105900),
  (145,  139900, 167900)
) AS v(id, online, oldp)
WHERE i.id = v.id
  AND i."localId" IN (
    SELECT l.id FROM "Local" l
    JOIN "Company" c ON c.id = l."companyId"
    WHERE c.domain IN ('europeatvstore.com', 'www.europeatvstore.com')
  );

-- 3) Verificación: deben verse los 17 con sus nuevos online/tachado.
SELECT id, name, "salePrice", "onlinePrice", "oldPrice"
FROM "Inventory"
WHERE id IN (404,407,3,800,799,383,683,1146,1141,1077,1152,1151,1148,1144,1082,149,145)
ORDER BY id;
