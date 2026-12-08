-- CORRECTIVO FAQ europeatvstore: merge robusto (maneja ecommerceContent
-- que no era objeto: json null / array corrupto por el || anterior).
BEGIN;

CREATE TABLE IF NOT EXISTS "_backup_faq_europeatvstore_fix" AS
SELECT id, "ecommerceContent", now() AS backed_up_at
FROM "Inventory"
WHERE "publishInEcommerce" = true AND "categoryId" IN (1,6,2,3,4,5,35,37,7,24,41,39,9,8,23,31,22,34)
  AND ("ecommerceContent" IS NULL
       OR jsonb_typeof("ecommerceContent") <> 'object'
       OR ("ecommerceContent" -> 'faq') IS NULL);

-- COCINA (categoria 1)
UPDATE "Inventory"
SET "ecommerceContent" =
  (CASE WHEN jsonb_typeof("ecommerceContent") = 'object' THEN "ecommerceContent" ELSE '{}'::jsonb END)
  || jsonb_build_object('faq', $faq$[{"q": "¿Es fácil de limpiar?", "a": "La mayoría de piezas en contacto con alimentos son desmontables y fáciles de lavar; revisa en la descripción cuáles son aptas para lavavajillas.", "open": true}, {"q": "¿Funciona con el voltaje de Colombia (110V)?", "a": "Sí, está pensado para funcionar con la corriente doméstica estándar de 110V."}, {"q": "¿Incluye los accesorios para usarlo?", "a": "Viene listo para usar con los accesorios que se indican en la descripción del producto."}, {"q": "¿El producto tiene garantía?", "a": "Sí. Todos nuestros productos cuentan con garantía por defectos de fábrica. Si presenta alguna falla, escríbenos y te ayudamos con el cambio o la solución."}, {"q": "¿Hacen envíos y puedo pagar contra entrega?", "a": "Sí. Enviamos a toda Colombia con pago contra entrega en las ciudades disponibles, además de los pagos en línea que aparecen al finalizar la compra."}]$faq$::jsonb)
WHERE "publishInEcommerce" = true
  AND "categoryId" = 1
  AND ("ecommerceContent" IS NULL
       OR jsonb_typeof("ecommerceContent") <> 'object'
       OR ("ecommerceContent" -> 'faq') IS NULL);

-- UTENSILIOS DE COCINA (categoria 6)
UPDATE "Inventory"
SET "ecommerceContent" =
  (CASE WHEN jsonb_typeof("ecommerceContent") = 'object' THEN "ecommerceContent" ELSE '{}'::jsonb END)
  || jsonb_build_object('faq', $faq$[{"q": "¿De qué material están hechos?", "a": "Usamos materiales aptos para contacto con alimentos (acero inoxidable, silicona o plástico libre de BPA según el producto); el detalle está en la descripción.", "open": true}, {"q": "¿Son aptos para lavavajillas?", "a": "Varios son aptos para lavavajillas; para alargar su vida útil recomendamos lavarlos a mano cuando sea posible."}, {"q": "¿Resisten altas temperaturas?", "a": "Están diseñados para uso en cocina; revisa en la descripción la temperatura máxima recomendada de cada utensilio."}, {"q": "¿El producto tiene garantía?", "a": "Sí. Todos nuestros productos cuentan con garantía por defectos de fábrica. Si presenta alguna falla, escríbenos y te ayudamos con el cambio o la solución."}, {"q": "¿Hacen envíos y puedo pagar contra entrega?", "a": "Sí. Enviamos a toda Colombia con pago contra entrega en las ciudades disponibles, además de los pagos en línea que aparecen al finalizar la compra."}]$faq$::jsonb)
WHERE "publishInEcommerce" = true
  AND "categoryId" = 6
  AND ("ecommerceContent" IS NULL
       OR jsonb_typeof("ecommerceContent") <> 'object'
       OR ("ecommerceContent" -> 'faq') IS NULL);

-- HERRAMIENTAS (categoria 2)
UPDATE "Inventory"
SET "ecommerceContent" =
  (CASE WHEN jsonb_typeof("ecommerceContent") = 'object' THEN "ecommerceContent" ELSE '{}'::jsonb END)
  || jsonb_build_object('faq', $faq$[{"q": "¿Es inalámbrica o funciona con cable?", "a": "Depende del modelo: en la descripción indicamos si es a batería recargable o con conexión a corriente.", "open": true}, {"q": "¿Trae batería y cargador incluidos?", "a": "Los modelos recargables incluyen su batería y cargador, salvo que se indique lo contrario en la descripción."}, {"q": "¿Sirve para uso doméstico o profesional?", "a": "Nuestras herramientas cubren desde uso doméstico hasta trabajos exigentes; revisa las especificaciones para elegir la adecuada."}, {"q": "¿El producto tiene garantía?", "a": "Sí. Todos nuestros productos cuentan con garantía por defectos de fábrica. Si presenta alguna falla, escríbenos y te ayudamos con el cambio o la solución."}, {"q": "¿Hacen envíos y puedo pagar contra entrega?", "a": "Sí. Enviamos a toda Colombia con pago contra entrega en las ciudades disponibles, además de los pagos en línea que aparecen al finalizar la compra."}]$faq$::jsonb)
WHERE "publishInEcommerce" = true
  AND "categoryId" = 2
  AND ("ecommerceContent" IS NULL
       OR jsonb_typeof("ecommerceContent") <> 'object'
       OR ("ecommerceContent" -> 'faq') IS NULL);

-- ASEO (categoria 3)
UPDATE "Inventory"
SET "ecommerceContent" =
  (CASE WHEN jsonb_typeof("ecommerceContent") = 'object' THEN "ecommerceContent" ELSE '{}'::jsonb END)
  || jsonb_build_object('faq', $faq$[{"q": "¿Necesita químicos para funcionar?", "a": "Muchos de nuestros productos de aseo limpian solo con agua o vapor; revisa la descripción para ver si requiere algún detergente.", "open": true}, {"q": "¿Es recargable o funciona con cable?", "a": "Depende del modelo; en la descripción indicamos si es a batería recargable o con conexión eléctrica."}, {"q": "¿Para qué superficies sirve?", "a": "Indicamos en cada producto las superficies recomendadas (pisos, vidrios, tapicería, etc.)."}, {"q": "¿El producto tiene garantía?", "a": "Sí. Todos nuestros productos cuentan con garantía por defectos de fábrica. Si presenta alguna falla, escríbenos y te ayudamos con el cambio o la solución."}, {"q": "¿Hacen envíos y puedo pagar contra entrega?", "a": "Sí. Enviamos a toda Colombia con pago contra entrega en las ciudades disponibles, además de los pagos en línea que aparecen al finalizar la compra."}]$faq$::jsonb)
WHERE "publishInEcommerce" = true
  AND "categoryId" = 3
  AND ("ecommerceContent" IS NULL
       OR jsonb_typeof("ecommerceContent") <> 'object'
       OR ("ecommerceContent" -> 'faq') IS NULL);

-- BARBERIA (categoria 4)
UPDATE "Inventory"
SET "ecommerceContent" =
  (CASE WHEN jsonb_typeof("ecommerceContent") = 'object' THEN "ecommerceContent" ELSE '{}'::jsonb END)
  || jsonb_build_object('faq', $faq$[{"q": "¿Es inalámbrica y cuánto dura la batería?", "a": "Sí, son recargables e inalámbricas. La autonomía varía según el modelo y la encuentras en la descripción.", "open": true}, {"q": "¿Las cuchillas se pueden cambiar?", "a": "Las cuchillas son de larga duración y, en los modelos que lo permiten, se pueden reemplazar; se indica en la descripción."}, {"q": "¿Incluye guías o peines de corte?", "a": "La mayoría incluye guías para diferentes largos; revisa los accesorios incluidos en cada producto."}, {"q": "¿El producto tiene garantía?", "a": "Sí. Todos nuestros productos cuentan con garantía por defectos de fábrica. Si presenta alguna falla, escríbenos y te ayudamos con el cambio o la solución."}, {"q": "¿Hacen envíos y puedo pagar contra entrega?", "a": "Sí. Enviamos a toda Colombia con pago contra entrega en las ciudades disponibles, además de los pagos en línea que aparecen al finalizar la compra."}]$faq$::jsonb)
WHERE "publishInEcommerce" = true
  AND "categoryId" = 4
  AND ("ecommerceContent" IS NULL
       OR jsonb_typeof("ecommerceContent") <> 'object'
       OR ("ecommerceContent" -> 'faq') IS NULL);

-- BELLEZA MUJER (categoria 5)
UPDATE "Inventory"
SET "ecommerceContent" =
  (CASE WHEN jsonb_typeof("ecommerceContent") = 'object' THEN "ecommerceContent" ELSE '{}'::jsonb END)
  || jsonb_build_object('faq', $faq$[{"q": "¿Sirve para todo tipo de cabello?", "a": "Sí, están diseñados para distintos tipos de cabello; algunos incluyen control de temperatura para un uso más seguro.", "open": true}, {"q": "¿Tienen control de temperatura?", "a": "Varios modelos permiten ajustar la temperatura; revisa la descripción de cada producto."}, {"q": "¿Funcionan con 110V?", "a": "Sí, funcionan con la corriente doméstica estándar de 110V de Colombia."}, {"q": "¿El producto tiene garantía?", "a": "Sí. Todos nuestros productos cuentan con garantía por defectos de fábrica. Si presenta alguna falla, escríbenos y te ayudamos con el cambio o la solución."}, {"q": "¿Hacen envíos y puedo pagar contra entrega?", "a": "Sí. Enviamos a toda Colombia con pago contra entrega en las ciudades disponibles, además de los pagos en línea que aparecen al finalizar la compra."}]$faq$::jsonb)
WHERE "publishInEcommerce" = true
  AND "categoryId" = 5
  AND ("ecommerceContent" IS NULL
       OR jsonb_typeof("ecommerceContent") <> 'object'
       OR ("ecommerceContent" -> 'faq') IS NULL);

-- CAMARAS (categoria 35)
UPDATE "Inventory"
SET "ecommerceContent" =
  (CASE WHEN jsonb_typeof("ecommerceContent") = 'object' THEN "ecommerceContent" ELSE '{}'::jsonb END)
  || jsonb_build_object('faq', $faq$[{"q": "¿Necesita wifi para funcionar?", "a": "La mayoría se conecta por wifi para ver la imagen desde el celular; algunos modelos admiten memoria para grabar sin internet.", "open": true}, {"q": "¿Graba de noche?", "a": "Los modelos con visión nocturna graban en la oscuridad; se indica en la descripción."}, {"q": "¿Incluye memoria para grabar?", "a": "Algunos incluyen memoria y otros la admiten por separado; revisa el detalle del producto."}, {"q": "¿El producto tiene garantía?", "a": "Sí. Todos nuestros productos cuentan con garantía por defectos de fábrica. Si presenta alguna falla, escríbenos y te ayudamos con el cambio o la solución."}, {"q": "¿Hacen envíos y puedo pagar contra entrega?", "a": "Sí. Enviamos a toda Colombia con pago contra entrega en las ciudades disponibles, además de los pagos en línea que aparecen al finalizar la compra."}]$faq$::jsonb)
WHERE "publishInEcommerce" = true
  AND "categoryId" = 35
  AND ("ecommerceContent" IS NULL
       OR jsonb_typeof("ecommerceContent") <> 'object'
       OR ("ecommerceContent" -> 'faq') IS NULL);

-- CONSOLAS (categoria 37)
UPDATE "Inventory"
SET "ecommerceContent" =
  (CASE WHEN jsonb_typeof("ecommerceContent") = 'object' THEN "ecommerceContent" ELSE '{}'::jsonb END)
  || jsonb_build_object('faq', $faq$[{"q": "¿Trae juegos incluidos?", "a": "Sí, nuestras consolas suelen venir con juegos precargados; la cantidad se indica en la descripción.", "open": true}, {"q": "¿Se conecta al televisor?", "a": "Sí, se conectan al TV mediante cable (AV o HDMI según el modelo)."}, {"q": "¿Incluye controles?", "a": "Incluyen los controles indicados en la descripción; muchos traen uno o dos mandos."}, {"q": "¿El producto tiene garantía?", "a": "Sí. Todos nuestros productos cuentan con garantía por defectos de fábrica. Si presenta alguna falla, escríbenos y te ayudamos con el cambio o la solución."}, {"q": "¿Hacen envíos y puedo pagar contra entrega?", "a": "Sí. Enviamos a toda Colombia con pago contra entrega en las ciudades disponibles, además de los pagos en línea que aparecen al finalizar la compra."}]$faq$::jsonb)
WHERE "publishInEcommerce" = true
  AND "categoryId" = 37
  AND ("ecommerceContent" IS NULL
       OR jsonb_typeof("ecommerceContent") <> 'object'
       OR ("ecommerceContent" -> 'faq') IS NULL);

-- DEPORTES (categoria 7)
UPDATE "Inventory"
SET "ecommerceContent" =
  (CASE WHEN jsonb_typeof("ecommerceContent") = 'object' THEN "ecommerceContent" ELSE '{}'::jsonb END)
  || jsonb_build_object('faq', $faq$[{"q": "¿Qué talla o tamaño maneja?", "a": "En la descripción encuentras las medidas y tallas disponibles de cada artículo.", "open": true}, {"q": "¿Sirve para principiantes?", "a": "Sí, nuestros artículos deportivos son aptos para todos los niveles; revisa las recomendaciones de uso."}, {"q": "¿De qué material está hecho?", "a": "Usamos materiales resistentes pensados para el uso deportivo; el detalle está en la descripción."}, {"q": "¿El producto tiene garantía?", "a": "Sí. Todos nuestros productos cuentan con garantía por defectos de fábrica. Si presenta alguna falla, escríbenos y te ayudamos con el cambio o la solución."}, {"q": "¿Hacen envíos y puedo pagar contra entrega?", "a": "Sí. Enviamos a toda Colombia con pago contra entrega en las ciudades disponibles, además de los pagos en línea que aparecen al finalizar la compra."}]$faq$::jsonb)
WHERE "publishInEcommerce" = true
  AND "categoryId" = 7
  AND ("ecommerceContent" IS NULL
       OR jsonb_typeof("ecommerceContent") <> 'object'
       OR ("ecommerceContent" -> 'faq') IS NULL);

-- HOGAR (categoria 24)
UPDATE "Inventory"
SET "ecommerceContent" =
  (CASE WHEN jsonb_typeof("ecommerceContent") = 'object' THEN "ecommerceContent" ELSE '{}'::jsonb END)
  || jsonb_build_object('faq', $faq$[{"q": "¿Es fácil de instalar?", "a": "Sí, la mayoría de nuestros productos para el hogar son de instalación sencilla y vienen con instrucciones.", "open": true}, {"q": "¿Qué incluye la compra?", "a": "En la descripción detallamos todo lo que incluye cada producto."}, {"q": "¿Funciona con corriente o batería?", "a": "Depende del modelo; lo indicamos en la descripción."}, {"q": "¿El producto tiene garantía?", "a": "Sí. Todos nuestros productos cuentan con garantía por defectos de fábrica. Si presenta alguna falla, escríbenos y te ayudamos con el cambio o la solución."}, {"q": "¿Hacen envíos y puedo pagar contra entrega?", "a": "Sí. Enviamos a toda Colombia con pago contra entrega en las ciudades disponibles, además de los pagos en línea que aparecen al finalizar la compra."}]$faq$::jsonb)
WHERE "publishInEcommerce" = true
  AND "categoryId" = 24
  AND ("ecommerceContent" IS NULL
       OR jsonb_typeof("ecommerceContent") <> 'object'
       OR ("ecommerceContent" -> 'faq') IS NULL);

-- HOLDERS (categoria 41)
UPDATE "Inventory"
SET "ecommerceContent" =
  (CASE WHEN jsonb_typeof("ecommerceContent") = 'object' THEN "ecommerceContent" ELSE '{}'::jsonb END)
  || jsonb_build_object('faq', $faq$[{"q": "¿Para qué dispositivos sirve?", "a": "Nuestros soportes son compatibles con la mayoría de celulares y tablets; revisa el rango de tamaño en la descripción.", "open": true}, {"q": "¿Es ajustable?", "a": "Sí, son ajustables en ángulo y agarre para mayor comodidad."}, {"q": "¿Se fija de forma segura?", "a": "Están diseñados con sujeción firme para mantener tu dispositivo estable."}, {"q": "¿El producto tiene garantía?", "a": "Sí. Todos nuestros productos cuentan con garantía por defectos de fábrica. Si presenta alguna falla, escríbenos y te ayudamos con el cambio o la solución."}, {"q": "¿Hacen envíos y puedo pagar contra entrega?", "a": "Sí. Enviamos a toda Colombia con pago contra entrega en las ciudades disponibles, además de los pagos en línea que aparecen al finalizar la compra."}]$faq$::jsonb)
WHERE "publishInEcommerce" = true
  AND "categoryId" = 41
  AND ("ecommerceContent" IS NULL
       OR jsonb_typeof("ecommerceContent") <> 'object'
       OR ("ecommerceContent" -> 'faq') IS NULL);

-- INTERCOMUNICADORES (categoria 39)
UPDATE "Inventory"
SET "ecommerceContent" =
  (CASE WHEN jsonb_typeof("ecommerceContent") = 'object' THEN "ecommerceContent" ELSE '{}'::jsonb END)
  || jsonb_build_object('faq', $faq$[{"q": "¿Necesita internet para funcionar?", "a": "Depende del modelo; algunos funcionan por wifi y otros de forma independiente. Lo indicamos en la descripción.", "open": true}, {"q": "¿Cuál es el alcance?", "a": "El alcance varía según el modelo y lo encuentras en las especificaciones."}, {"q": "¿Es fácil de instalar?", "a": "Sí, la instalación es sencilla y viene con instrucciones."}, {"q": "¿El producto tiene garantía?", "a": "Sí. Todos nuestros productos cuentan con garantía por defectos de fábrica. Si presenta alguna falla, escríbenos y te ayudamos con el cambio o la solución."}, {"q": "¿Hacen envíos y puedo pagar contra entrega?", "a": "Sí. Enviamos a toda Colombia con pago contra entrega en las ciudades disponibles, además de los pagos en línea que aparecen al finalizar la compra."}]$faq$::jsonb)
WHERE "publishInEcommerce" = true
  AND "categoryId" = 39
  AND ("ecommerceContent" IS NULL
       OR jsonb_typeof("ecommerceContent") <> 'object'
       OR ("ecommerceContent" -> 'faq') IS NULL);

-- JUGUETERIA (categoria 9)
UPDATE "Inventory"
SET "ecommerceContent" =
  (CASE WHEN jsonb_typeof("ecommerceContent") = 'object' THEN "ecommerceContent" ELSE '{}'::jsonb END)
  || jsonb_build_object('faq', $faq$[{"q": "¿Para qué edad es recomendado?", "a": "En la descripción indicamos la edad recomendada de cada juguete.", "open": true}, {"q": "¿Funciona con pilas?", "a": "Algunos juguetes funcionan con pilas; revisa en la descripción si vienen incluidas."}, {"q": "¿El material es seguro para niños?", "a": "Usamos materiales seguros y resistentes pensados para niños."}, {"q": "¿El producto tiene garantía?", "a": "Sí. Todos nuestros productos cuentan con garantía por defectos de fábrica. Si presenta alguna falla, escríbenos y te ayudamos con el cambio o la solución."}, {"q": "¿Hacen envíos y puedo pagar contra entrega?", "a": "Sí. Enviamos a toda Colombia con pago contra entrega en las ciudades disponibles, además de los pagos en línea que aparecen al finalizar la compra."}]$faq$::jsonb)
WHERE "publishInEcommerce" = true
  AND "categoryId" = 9
  AND ("ecommerceContent" IS NULL
       OR jsonb_typeof("ecommerceContent") <> 'object'
       OR ("ecommerceContent" -> 'faq') IS NULL);

-- MASAJEADORES Y SALUD (categoria 8)
UPDATE "Inventory"
SET "ecommerceContent" =
  (CASE WHEN jsonb_typeof("ecommerceContent") = 'object' THEN "ecommerceContent" ELSE '{}'::jsonb END)
  || jsonb_build_object('faq', $faq$[{"q": "¿Es recargable?", "a": "La mayoría son recargables por USB; la autonomía se indica en la descripción.", "open": true}, {"q": "¿Tiene varios niveles de intensidad?", "a": "Sí, muchos modelos cuentan con distintos niveles y modos; revisa el detalle del producto."}, {"q": "¿Lo puede usar cualquier persona?", "a": "Son de uso general para alivio y bienestar; ante alguna condición médica, consulta a tu médico antes de usarlo."}, {"q": "¿El producto tiene garantía?", "a": "Sí. Todos nuestros productos cuentan con garantía por defectos de fábrica. Si presenta alguna falla, escríbenos y te ayudamos con el cambio o la solución."}, {"q": "¿Hacen envíos y puedo pagar contra entrega?", "a": "Sí. Enviamos a toda Colombia con pago contra entrega en las ciudades disponibles, además de los pagos en línea que aparecen al finalizar la compra."}]$faq$::jsonb)
WHERE "publishInEcommerce" = true
  AND "categoryId" = 8
  AND ("ecommerceContent" IS NULL
       OR jsonb_typeof("ecommerceContent") <> 'object'
       OR ("ecommerceContent" -> 'faq') IS NULL);

-- MASCOTAS (categoria 23)
UPDATE "Inventory"
SET "ecommerceContent" =
  (CASE WHEN jsonb_typeof("ecommerceContent") = 'object' THEN "ecommerceContent" ELSE '{}'::jsonb END)
  || jsonb_build_object('faq', $faq$[{"q": "¿Para qué tamaño de mascota sirve?", "a": "En la descripción indicamos para qué tamaño o tipo de mascota está recomendado.", "open": true}, {"q": "¿Es fácil de limpiar?", "a": "Sí, está pensado para limpiarse con facilidad; revisa las instrucciones del producto."}, {"q": "¿De qué material está hecho?", "a": "Usamos materiales resistentes y seguros para tu mascota."}, {"q": "¿El producto tiene garantía?", "a": "Sí. Todos nuestros productos cuentan con garantía por defectos de fábrica. Si presenta alguna falla, escríbenos y te ayudamos con el cambio o la solución."}, {"q": "¿Hacen envíos y puedo pagar contra entrega?", "a": "Sí. Enviamos a toda Colombia con pago contra entrega en las ciudades disponibles, además de los pagos en línea que aparecen al finalizar la compra."}]$faq$::jsonb)
WHERE "publishInEcommerce" = true
  AND "categoryId" = 23
  AND ("ecommerceContent" IS NULL
       OR jsonb_typeof("ecommerceContent") <> 'object'
       OR ("ecommerceContent" -> 'faq') IS NULL);

-- PROYECTORES (categoria 31)
UPDATE "Inventory"
SET "ecommerceContent" =
  (CASE WHEN jsonb_typeof("ecommerceContent") = 'object' THEN "ecommerceContent" ELSE '{}'::jsonb END)
  || jsonb_build_object('faq', $faq$[{"q": "¿Se conecta al celular?", "a": "Sí, la mayoría se conecta a celular, USB o HDMI; revisa las entradas en la descripción.", "open": true}, {"q": "¿Sirve en espacios con luz?", "a": "Rinden mejor en ambientes oscuros; para una mejor imagen recomendamos poca luz."}, {"q": "¿Incluye control y cables?", "a": "Incluyen los accesorios indicados en la descripción (control remoto y cables según el modelo)."}, {"q": "¿El producto tiene garantía?", "a": "Sí. Todos nuestros productos cuentan con garantía por defectos de fábrica. Si presenta alguna falla, escríbenos y te ayudamos con el cambio o la solución."}, {"q": "¿Hacen envíos y puedo pagar contra entrega?", "a": "Sí. Enviamos a toda Colombia con pago contra entrega en las ciudades disponibles, además de los pagos en línea que aparecen al finalizar la compra."}]$faq$::jsonb)
WHERE "publishInEcommerce" = true
  AND "categoryId" = 31
  AND ("ecommerceContent" IS NULL
       OR jsonb_typeof("ecommerceContent") <> 'object'
       OR ("ecommerceContent" -> 'faq') IS NULL);

-- STREAMING (categoria 22)
UPDATE "Inventory"
SET "ecommerceContent" =
  (CASE WHEN jsonb_typeof("ecommerceContent") = 'object' THEN "ecommerceContent" ELSE '{}'::jsonb END)
  || jsonb_build_object('faq', $faq$[{"q": "¿Con qué televisores es compatible?", "a": "Funciona con televisores que tengan entrada HDMI.", "open": true}, {"q": "¿Necesita internet?", "a": "Sí, requiere conexión wifi para reproducir contenido en línea."}, {"q": "¿Trae control remoto?", "a": "Sí, incluye control remoto; revisa el detalle del producto."}, {"q": "¿El producto tiene garantía?", "a": "Sí. Todos nuestros productos cuentan con garantía por defectos de fábrica. Si presenta alguna falla, escríbenos y te ayudamos con el cambio o la solución."}, {"q": "¿Hacen envíos y puedo pagar contra entrega?", "a": "Sí. Enviamos a toda Colombia con pago contra entrega en las ciudades disponibles, además de los pagos en línea que aparecen al finalizar la compra."}]$faq$::jsonb)
WHERE "publishInEcommerce" = true
  AND "categoryId" = 22
  AND ("ecommerceContent" IS NULL
       OR jsonb_typeof("ecommerceContent") <> 'object'
       OR ("ecommerceContent" -> 'faq') IS NULL);

-- TERMOS (categoria 34)
UPDATE "Inventory"
SET "ecommerceContent" =
  (CASE WHEN jsonb_typeof("ecommerceContent") = 'object' THEN "ecommerceContent" ELSE '{}'::jsonb END)
  || jsonb_build_object('faq', $faq$[{"q": "¿Cuánto tiempo conserva la temperatura?", "a": "Conserva frío o caliente por varias horas; el tiempo exacto se indica en la descripción.", "open": true}, {"q": "¿Qué capacidad tiene?", "a": "La capacidad se indica en la descripción de cada termo."}, {"q": "¿De qué material está hecho?", "a": "Está fabricado en acero inoxidable de doble pared, libre de BPA."}, {"q": "¿El producto tiene garantía?", "a": "Sí. Todos nuestros productos cuentan con garantía por defectos de fábrica. Si presenta alguna falla, escríbenos y te ayudamos con el cambio o la solución."}, {"q": "¿Hacen envíos y puedo pagar contra entrega?", "a": "Sí. Enviamos a toda Colombia con pago contra entrega en las ciudades disponibles, además de los pagos en línea que aparecen al finalizar la compra."}]$faq$::jsonb)
WHERE "publishInEcommerce" = true
  AND "categoryId" = 34
  AND ("ecommerceContent" IS NULL
       OR jsonb_typeof("ecommerceContent") <> 'object'
       OR ("ecommerceContent" -> 'faq') IS NULL);

COMMIT;
