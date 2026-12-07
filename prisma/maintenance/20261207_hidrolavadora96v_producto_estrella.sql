-- Contenido "PRODUCTO ESTRELLA" para la Hidrolavadora Portátil Inalámbrica 96V
-- (Inventory id 799) de europeatvstore: garantía 6 meses, destacada en la tienda,
-- viñetas llamativas y bloques "cómo se usa" (con sus propias fotos/video).
--
-- REQUISITOS: correr DESPUÉS de la migración 20261207130000 (columna
-- ecommerceContent) y del deploy del backend. Idempotente; con respaldo.

-- 1) RESPALDO del contenido actual (reversible).
CREATE TABLE IF NOT EXISTS "_backup_ecommercecontent_20261207" (
  inventory_id      integer PRIMARY KEY,
  ecommerce_content jsonb,
  backed_up_at      timestamptz DEFAULT now()
);
INSERT INTO "_backup_ecommercecontent_20261207" (inventory_id, ecommerce_content)
SELECT id, "ecommerceContent" FROM "Inventory" WHERE id = 799
ON CONFLICT (inventory_id) DO NOTHING;

-- 2) CONTENIDO estrella (editable luego desde el CRM).
UPDATE "Inventory"
SET "ecommerceContent" = jsonb_build_object(
  'featured', true,
  'warranty', '6 meses de garantía',
  'highlights', jsonb_build_array(
    'Sin cables ni enchufes: funciona con batería recargable',
    '2 baterías incluidas: una trabaja mientras la otra carga',
    'Boquilla giratoria 6 en 1: de chorro potente a ducha suave',
    'Espumador incluido para aplicar jabón en segundos',
    'Lava carro, moto, bici, pisos, patios y hasta riega las matas',
    '6 meses de garantía'
  ),
  'usage', jsonb_build_array(
    jsonb_build_object(
      'type', 'image',
      'url',  'https://res.cloudinary.com/dl7g5sslz/image/upload/v1796350414/inventory/HERRAMIENTAS/hm5f0omtjzowfcmmi52r.jpg',
      'title','Lava donde quieras, sin enchufes',
      'text', 'Funciona con batería recargable: sácala al patio, al parqueadero o a la finca sin depender de un tomacorriente.'
    ),
    jsonb_build_object(
      'type', 'image',
      'url',  'https://res.cloudinary.com/dl7g5sslz/image/upload/v1796350415/inventory/HERRAMIENTAS/plwkhbmux3rkixaywu84.jpg',
      'title','Espuma y 6 chorros en un solo equipo',
      'text', 'Aplica jabón con el frasco espumador y cambia el tipo de chorro con la boquilla giratoria 6 en 1.'
    ),
    jsonb_build_object(
      'type', 'video',
      'url',  'https://res.cloudinary.com/dl7g5sslz/video/upload/v1796389728/inventory/HERRAMIENTAS/l3lvjms2s1tfdlwhvtdm.mp4',
      'title','Míralo en acción',
      'text', 'Toma el agua de un balde con su manguera y filtro, o directo de la llave.'
    )
  )
)
WHERE id = 799;

-- 3) Corrige la ESPECIFICACIÓN de garantía (decía "30 días") para que no se
--    contradiga con los 6 meses mostrados. Solo si existe esa spec.
UPDATE "InventorySpecification"
SET "value" = '6 meses'
WHERE "inventoryId" = 799
  AND lower("key") LIKE '%garant%';
