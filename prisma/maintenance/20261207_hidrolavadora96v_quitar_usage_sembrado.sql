-- Ajuste: QUITA los bloques "cómo se usa" que se habían sembrado con las fotos/
-- video del propio inventario de la Hidrolavadora 96V (id 799). Esa sección debe
-- quedar vacía para subir aparte flyers/videos de funcionalidad (no reusar la
-- galería del inventario). Conserva featured, garantía y viñetas. Idempotente.

UPDATE "Inventory"
SET "ecommerceContent" = ("ecommerceContent" - 'usage')
WHERE id = 799
  AND "ecommerceContent" ? 'usage';
