-- Ajuste de envíos de la tienda online de EUROPEATVSTORE (Company.storeShipping).
--
-- Reglas pedidas:
--   1) Envío GRATIS desde $100.000 (freeFrom global) en cualquier transportadora.
--   2) Debajo de $100.000, tarifa NACIONAL plana de $18.000 para TODAS las
--      transportadoras (corrige la fuga de Interrapidísimo, que estaba en $0).
--   3) >= $100.000 queda gratis (lo resuelve freeFrom, también en zonas apartadas).
--
-- NO toca las tarifas por ZONA APARTADA (overrides por departamento): reflejan el
-- costo real y bajarlas a $18.000 sería perder dinero en esas zonas. Tampoco toca
-- días de entrega, logo, cod ni enabled de cada transportadora. Idempotente.

-- 1) RESPALDO del valor actual (para poder revertir el cambio).
CREATE TABLE IF NOT EXISTS "_backup_storeshipping_20261207" (
  company_id    integer PRIMARY KEY,
  domain        text,
  store_shipping jsonb,
  backed_up_at  timestamptz DEFAULT now()
);

INSERT INTO "_backup_storeshipping_20261207" (company_id, domain, store_shipping)
SELECT "id", "domain", "storeShipping"
FROM "Company"
WHERE "domain" = 'europeatvstore.com'
ON CONFLICT (company_id) DO NOTHING;

-- 2) CAMBIO: tarifa nacional plana $18.000 en cada transportadora + freeFrom $100.000.
UPDATE "Company" AS c
SET "storeShipping" = jsonb_set(
      CASE
        WHEN jsonb_typeof(c."storeShipping" -> 'carriers') = 'array' THEN
          jsonb_set(
            c."storeShipping",
            '{carriers}',
            (
              SELECT jsonb_agg(
                       jsonb_set(elem, '{national,cost}', '18000'::jsonb, true)
                     )
              FROM jsonb_array_elements(c."storeShipping" -> 'carriers') AS elem
            ),
            true
          )
        ELSE c."storeShipping"
      END,
      '{freeFrom}',
      '100000'::jsonb,
      true
    )
WHERE c."domain" = 'europeatvstore.com'
  AND c."storeShipping" IS NOT NULL;
