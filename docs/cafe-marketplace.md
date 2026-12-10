# Marketplace del café · "De la Finca a tu Taza" (backend)

Tipo de negocio `CAFE_MARKETPLACE`. Un solo negocio (la plataforma) donde cada
**marca de café es un `Local`** de esa empresa. Este documento cubre la **Fase 1**:
tipo, roles, modelos, alta asistida (perfil, pasos, colecciones, caficultores,
ficha de café) y el panel básico de la marca. Pedidos, subpedidos, pagos,
liquidaciones y tienda pública llegan en las fases siguientes.

## Aislamiento: cómo no tocamos los demás tipos

Todo vive en `src/cafe-marketplace/`. Las piezas clave:

| Pieza | Archivo | Qué hace |
|---|---|---|
| `esCafeMarketplace(company)` | `common/es-cafe-marketplace.util.ts` | Único punto para saber si una empresa es el marketplace. Nadie compara el texto del tipo por su cuenta. |
| `CafeMarketplaceGuard` | `common/cafe-marketplace.guard.ts` | Va en **todos** los controladores del módulo. Lee `company.type` de la BD y responde **404** si la empresa no es `CAFE_MARKETPLACE`. |
| `RolesMarcaInterceptor` | `common/roles-marca.interceptor.ts` | Interceptor global que **solo actúa si el rol es de marca**. Cierra por defecto todo lo que no sea el panel de marca y el perfil propio (ver abajo). Para cualquier otro rol no hace nada. |
| `assertRolAsignableEnEmpresa` | `common/roles-marca.util.ts` | Los roles de marca solo se asignan en el marketplace y con sede; en el marketplace no se asigna `ADMIN`. |

Cambios fuera del módulo (todos pequeños y condicionados al tipo o a los roles nuevos):

- `prisma/schema.prisma`: dos valores nuevos en `Role`, tablas nuevas y dos
  relaciones **virtuales** (`Local.marcaPerfil`, `Inventory.productoCafe`) que no
  crean columnas.
- `src/app.module.ts`: importa `CafeMarketplaceModule`.
- `src/auth/auth.service.ts#registerBusiness`: rechaza `CAFE_MARKETPLACE`.
- `src/business-types/business-types.service.ts#publicList`: no lo muestra en la landing.
- `src/enums/enums.service.ts#getRoles`: el select genérico de roles no ofrece los roles de marca.
- `src/users/users.service.ts`: llama a `assertRolAsignableEnEmpresa` al crear/editar usuarios.
  Para cualquier rol que no sea de marca ni `ADMIN` no consulta nada; con `ADMIN`
  hace una lectura del tipo de la empresa y, si no es el marketplace, sigue igual que antes.

El tipo **no** se agrega al enum `BusinessType`: vive solo como fila de
`BusinessTypeConfig`, así no entra en la semilla automática ni en el registro.

## Roles

| Rol | Quién | Acceso en Fase 1 |
|---|---|---|
| `SUPER_ADMIN` (de la empresa del marketplace) | Operador de la plataforma | Todo el módulo de administración (`/cafe-mkt/...`) más las pantallas actuales del CRM (sedes, inventario, usuarios…). |
| `MARCA_ALIADA` | Usuario de la marca (caficultor/dueño) | Solo `/cafe-mkt/marca/*` y su perfil de usuario. Acotado a su `localId`. |
| `OPERADOR_MARCA` | Empacador de la marca | Solo su perfil de usuario. La cola de despacho llega en la Fase 2. |

Reglas:

- Un usuario de marca **siempre** tiene `localId` (su marca).
- En el marketplace **nunca** se asigna `ADMIN`: las operaciones por registro del
  inventario acotan por empresa y no por local, así que un `ADMIN` de una marca
  podría editar productos de otra.
- Rutas que un rol de marca puede usar fuera del módulo (lista cerrada en
  `RUTAS_PERMITIDAS_ROL_MARCA`): `GET /auth/me`, `PATCH /auth/me/password`,
  `GET|PATCH /users/me/profile`, `POST /users/upload-avatar`, `DELETE /users/avatar`,
  `GET /notifications`, `GET /notifications/unread-count`,
  `PATCH /notifications/read-all`, `PATCH /notifications/:id/read`,
  `POST /push/subscribe|unsubscribe`. `PATCH /auth/me` queda **fuera** a propósito:
  reenvía el body a `updateUser`, que acepta `role` y `localId`.
- El cliente es de la plataforma: ningún endpoint de la marca devuelve datos de clientes.

## Modelos (Prisma)

Todos con estados en texto validados en los DTOs (`common/cafe-marketplace.constants.ts`).

| Modelo | Relación | Campos principales |
|---|---|---|
| `MarcaPerfil` | 1:1 con `Local` (`localId @unique`) | `companyId`, `slug` (único por empresa), `nombrePublico`, `eslogan`, `quienesSomos`, `historia`, `productorNombre/FotoUrl`, `pais` (`CO`), `departamento`, `municipio`, `vereda`, `finca`, `alturaMsnm`, `variedades[]`, `logoUrl`, `portadaUrl`, `galeria`, `sitioWeb`, `redes`, `certificaciones`, `youtubeHistoriaCortoId/LargoId`, `youtubeProcesoCortoId/LargoId`, `comisionPct`, `slaDespachoHoras` (48), `estadoMarca` (`BORRADOR`/`ACTIVA`/`SUSPENDIDA`), datos bancarios, `seoTitulo`, `seoDescripcion` |
| `MarcaProcesoPaso` | N:1 con `MarcaPerfil` | `orden`, `titulo`, `descripcion`, `fotoUrl`, `videoClipUrl` |
| `ProductoCafe` | 1:1 con `Inventory` (`inventoryId @unique`), N:1 con `MarcaPerfil` | `variedad`, `proceso` (`LAVADO`/`NATURAL`/`HONEY`), `tueste` (`CLARO`/`MEDIO`/`OSCURO`), `molienda` (`GRANO`/`MEDIA`/`FINA`), `pesoG`, `notasTaza[]`, `puntajeSca`, `estadoAprobacion` (`PENDIENTE`/`APROBADO`/`RECHAZADO`), `disponible` |
| `MarcaColeccion` | N:1 con `MarcaPerfil` | `nombre`, `slug` (único por marca), `descripcion`, `orden`, `destacada`, `visible` |
| `ProductoColeccion` | N:M `ProductoCafe` ↔ `MarcaColeccion` | `orden` |
| `Caficultor` | N:1 con `MarcaPerfil` | `nombre`, `fotoUrl`, `vereda`, `municipio`, `finca`, `alturaMsnm`, `variedades[]`, `historiaCorta`, `youtubeCortoId/LargoId`, `esLaMarca`, `orden`, `publicado`, `autorizacionUrl`, `autorizacionFecha` |
| `ProductoCaficultor` | N:M `ProductoCafe` ↔ `Caficultor` | — |

Notas:

- Precio, stock, fotos y variantes siguen en `Inventory`/`InventoryVariant`. La
  ficha de café solo agrega lo propio del café.
- `ProductoCafe.disponible` es el "agotado/disponible" que marca la propia marca.
  No toca `Inventory.available` ni el stock.
- De YouTube solo se guarda el **id** del video (11 caracteres), nunca la URL.
- Al borrar un `Local` se borra en cascada su perfil y todo lo que cuelga de él.

## Reglas de negocio

- **Slug de marca único por empresa** (`@@unique([companyId, slug])`). Si no se
  envía, se genera del nombre (`Café Pitayó` → `cafe-pitayo`).
- **Activar una marca** (`estadoMarca = ACTIVA`) exige `nombrePublico`, `slug` y
  `comisionPct`. La comisión no tiene valor por defecto: es una decisión por marca.
- **Borrar una marca** solo en `BORRADOR`; si ya operó, se suspende.
- **Caficultor publicado ⇒ autorización firmada** (Ley 1581 de 2012): documento
  (`autorizacionUrl`) y fecha de firma no futura (`autorizacionFecha`). Se valida
  sobre el estado final (también impide quitar la autorización a uno publicado) y
  la BD lo refuerza con el `CHECK` `Caficultor_publicado_requiere_autorizacion`.
- Productos de una colección o con ficha de café: deben ser del **local de la marca**.
- Caficultores de un producto: deben ser de la **misma marca**.

## Endpoints

Todos requieren JWT y una empresa `CAFE_MARKETPLACE` (si no, 404). Respuesta
estándar `{ success, data, message? }`.

### Administración (`SUPER_ADMIN`)

Las marcas se identifican por el id de su `Local`.

| Método | Ruta | Descripción |
|---|---|---|
| GET | `/cafe-mkt/roles` | Roles asignables a usuarios de marca |
| GET | `/cafe-mkt/marcas` | Lista de marcas |
| POST | `/cafe-mkt/marcas` | Crea el perfil sobre un local existente (`localId`, `nombrePublico`, …) |
| GET | `/cafe-mkt/marcas/:localId` | Perfil con pasos, colecciones y caficultores |
| PATCH | `/cafe-mkt/marcas/:localId` | Edita el perfil (incluye estado, comisión, datos bancarios, SEO) |
| DELETE | `/cafe-mkt/marcas/:localId` | Borra el perfil (solo en `BORRADOR`) |
| GET | `/cafe-mkt/marcas/:localId/pasos` | Pasos del proceso |
| POST | `/cafe-mkt/marcas/:localId/pasos` | Crea un paso (al final si no se envía `orden`) |
| PUT | `/cafe-mkt/marcas/:localId/pasos/orden` | Reordena: `{ ids: [...] }` con todos los pasos |
| PATCH | `/cafe-mkt/pasos/:id` | Edita un paso |
| DELETE | `/cafe-mkt/pasos/:id` | Borra un paso |
| GET | `/cafe-mkt/marcas/:localId/colecciones` | Colecciones con sus productos |
| POST | `/cafe-mkt/marcas/:localId/colecciones` | Crea una colección |
| PATCH | `/cafe-mkt/colecciones/:id` | Edita una colección |
| DELETE | `/cafe-mkt/colecciones/:id` | Borra una colección |
| PUT | `/cafe-mkt/colecciones/:id/productos` | Reemplaza sus productos: `{ inventoryIds: [...] }` en orden |
| GET | `/cafe-mkt/marcas/:localId/caficultores` | Caficultores de la marca |
| POST | `/cafe-mkt/marcas/:localId/caficultores` | Crea un caficultor |
| PUT | `/cafe-mkt/marcas/:localId/caficultores/orden` | Reordena: `{ ids: [...] }` |
| PATCH | `/cafe-mkt/caficultores/:id` | Edita (publicar exige autorización) |
| DELETE | `/cafe-mkt/caficultores/:id` | Borra un caficultor |
| GET | `/cafe-mkt/productos/:inventoryId` | Ficha de café del producto con caficultores y colecciones |
| PUT | `/cafe-mkt/productos/:inventoryId` | Crea o actualiza la ficha (incluye `estadoAprobacion`) |
| PUT | `/cafe-mkt/productos/:inventoryId/caficultores` | Reemplaza sus caficultores: `{ caficultorIds: [...] }` |

### Panel de marca (`MARCA_ALIADA`)

La marca se resuelve desde el usuario autenticado (`req.user.localId`), nunca desde la URL.

| Método | Ruta | Descripción |
|---|---|---|
| GET | `/cafe-mkt/marca/perfil` | Su perfil (número de cuenta enmascarado) |
| GET | `/cafe-mkt/marca/productos` | Productos de su local: `inventoryId`, `nombre`, `estado`, `disponible`, `estadoAprobacion` |
| PATCH | `/cafe-mkt/marca/productos/:inventoryId/disponibilidad` | `{ disponible: boolean }` (agotado/disponible) |

## Migración

Tres migraciones aditivas e idempotentes, en orden:

1. `20261210120000_cafe_mkt_roles`: `ALTER TYPE "Role" ADD VALUE IF NOT EXISTS`
   para `MARCA_ALIADA` y `OPERADOR_MARCA`. Va sola porque un valor nuevo de enum
   no se puede usar en la misma transacción que lo crea.
2. `20261210120100_cafe_mkt_modelos`: crea las 7 tablas, índices, llaves foráneas
   y el `CHECK` del caficultor. No toca tablas existentes.
3. `20261210120200_cafe_mkt_tipo_negocio`: inserta la fila `CAFE_MARKETPLACE` en
   `BusinessTypeConfig` con `ON CONFLICT DO NOTHING` (si la plataforma ya la
   editó, no se pisa).

Cómo correrla:

```bash
# Producción / staging (aplica solo las pendientes, no pide confirmación)
npx prisma migrate deploy
npx prisma generate

# Local
npx prisma migrate dev   # o migrate deploy si no quieres generar nada nuevo
```

Si en algún ambiente las migraciones se aplican a mano, basta con correr los tres
`migration.sql` en ese orden: todos se pueden repetir sin error.

Verificación rápida:

```sql
SELECT unnest(enum_range(NULL::"Role"));  -- aparecen los 2 roles nuevos
SELECT type, active, roles FROM "BusinessTypeConfig" WHERE type = 'CAFE_MARKETPLACE';
SELECT to_regclass('"MarcaPerfil"'), to_regclass('"Caficultor"');
```

## Puesta en marcha (alta de la empresa y de una marca)

1. **Empresa del marketplace** (desde la plataforma): tipo `CAFE_MARKETPLACE`, con
   `paidUntil = null`, `selfRegistered = false`, `plan = null` (sin límite de
   sedes), `requireCashOpen = false`, `taxAlertsEnabled = false`,
   `publicPageEnabled = false` y **sin** `slug` (si no, `GET /inventory/public/:slug`
   publicaría productos sin aprobar). Ver informe de la Fase 0, sección 8.
2. **Marca** (desde el CRM, como `SUPER_ADMIN` del marketplace):
   1. Crear el local de la marca en Sedes (mientras esté en borrador, dejar el
      local con `status` distinto de `ACTIVO` para que no salga en `GET /public/locals`).
   2. `POST /cafe-mkt/marcas` con `localId` y `nombrePublico`.
   3. Pasos, colecciones y caficultores (con autorización) desde sus endpoints.
   4. Productos en Inventario, en el local de la marca; luego su ficha de café
      (`PUT /cafe-mkt/productos/:inventoryId`) y su aprobación.
   5. Usuario de la marca con rol `MARCA_ALIADA` y `localId` = local de la marca.
   6. `PATCH /cafe-mkt/marcas/:localId` con `comisionPct` y `estadoMarca: ACTIVA`.

## Pruebas

Specs (Prisma simulado, sin BD):

- `common/es-cafe-marketplace.util.spec.ts`: el helper.
- `common/cafe-marketplace.guard.spec.ts`: 404 para COMERCIO, CARNICERIA, BARBERIA, RESTAURANTE.
- `common/roles-marca.util.spec.ts` y `common/roles-marca.interceptor.spec.ts`: exclusión de los roles nuevos.
- `src/auth/auth.register-business.spec.ts`, `src/business-types/business-types.public-list.spec.ts`,
  `src/enums/enums.roles.spec.ts`: bloqueo en registro, landing y select de roles, y que los tipos existentes siguen igual.
- `caficultores/caficultor.rules.spec.ts` y `caficultores/caficultores.service.spec.ts`: autorización obligatoria.
- `marcas/marcas.service.spec.ts`: slug único por empresa, activación, borrado.
- `panel-marca/panel-marca.service.spec.ts`: la marca solo ve lo suyo y nada de clientes.

```bash
npm test -- cafe-marketplace auth.register-business business-types.public-list enums.roles
```

## Pendiente para las siguientes fases

- Fase 2: tienda pública multimarca (endpoints `public/cafe-mkt/...` con
  `WebsiteGuard` + guard del marketplace), pedidos/subpedidos, cola de despacho
  para `OPERADOR_MARCA`, pagos con la cuenta Wompi propia del marketplace detrás
  de una interfaz de pasarela.
- Presentaciones del café (peso/molienda) como variantes: por decidir.
