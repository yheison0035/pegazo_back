# Bot de captación de Pegazo — puesta en marcha

Embudo comercial por WhatsApp: un prospecto escribe al número del bot, un flujo
guiado (botones/listas) lo califica, arma los módulos a su medida, da el precio
y **cierra pasando la conversación a una persona** para coordinar el pago y los
accesos. Todo queda en el panel **Plataforma → Prospectos**.

> Estado: **EN VIVO en producción** (16/12/2026). Número del bot **+57 313 327 4389**
> conectado a la WhatsApp Cloud API, WABA suscrita a la app `captacion-pegazo`,
> migración aplicada en prod y probado con un mensaje real.

## Modelo comercial (importante)

- **No hay demos ni pruebas gratis.** Montar Pegazo implica trabajo de configuración,
  así que el flujo no ofrece "prueba" ni "demo".
- Para arrancar, el cliente **paga el primer mes ($150.000)**; luego se le **crean las
  credenciales** y se empieza el montaje con él por el mismo chat.
- **Todos los interesados terminan en la captura de datos de registro.** El bot:
  1. Califica el negocio (tipo, qué vende, nº de sedes, principal necesidad, sistema
     actual, nombre, ciudad). Si el negocio no está listado, salta el cuestionario y lo
     marca para crear el vertical, pero **igual lo lleva al registro**.
  2. Da el precio y el modelo (pago → credenciales → montaje) y pregunta
     *"¿Avanzamos con tu registro?"*.
  3. Al aceptar, **captura los datos para crear las credenciales**: nombre completo,
     cédula, celular, correo de la empresa, fecha de nacimiento, nombre de la empresa y
     NIT. Informa que **facturación y nómina electrónica arrancan en febrero**.
  4. Cierra confirmando los datos y **avisa al equipo** para crear accesos y coordinar
     el pago. Los datos quedan en `profile` del lead (visibles en el panel).
- Estados del embudo: `EN_CURSO` → `CALIFICADO` (registro completo, crear credenciales),
  `NUEVO_TIPO` (negocio no listado: crear vertical; igual trae datos de registro),
  `HUMANO` (pidió hablar con alguien o tiene dudas antes de registrarse), y manualmente
  desde el panel `GANADO` / `PERDIDO`.

## Piezas

| Capa | Archivos |
|---|---|
| Motor de conversación (máquina de estados, puro) | `conversation-engine.ts` |
| Persistencia + API del panel | `platform-leads.service.ts`, `platform-leads.controller.ts`, `dto/` |
| Transporte WhatsApp (envío + firma) | `whatsapp-bot.service.ts` |
| Webhook de Meta (público) | `platform-leads-webhook.controller.ts` |
| Tablas | `PlatformLead`, `PlatformLeadMessage`, enum `PlatformLeadStatus` |
| Panel (repo del front) | `src/app/platform/leads/page.js` + `src/config/platformNavigation.js` |

## Orden de despliegue (llave en mano)

1. **Migración en prod** (se corre a mano, como las anteriores; en prod no se usa
   `prisma migrate deploy`):
   ```bash
   psql "$DATABASE_URL_PROD" -1 -v ON_ERROR_STOP=1 \
     -f prisma/migrations/20261216120000_platform_leads/migration.sql
   ```
   Verificar: deben existir las tablas `PlatformLead` y `PlatformLeadMessage` y
   el tipo `PlatformLeadStatus`.

2. **Backend** (`pegazo_back`): desplegar (push a `main` → Railway).

3. **Front** (`pegazo_front`): desplegar (push a `main` → Vercel). Aparece
   **Plataforma → Prospectos**.

4. **Variables de entorno en Railway** (backend):

   | Variable | Qué es |
   |---|---|
   | `WHATSAPP_BOT_TOKEN` | Token permanente (System User) con `whatsapp_business_messaging` |
   | `WHATSAPP_BOT_PHONE_ID` | `phone_number_id` del número del bot |
   | `WHATSAPP_BOT_VERIFY_TOKEN` | Cadena inventada (la misma que pongas en Meta) |
   | `WHATSAPP_BOT_APP_SECRET` | App secret (Meta → App → Configuración → Básico) |
   | `WHATSAPP_BOT_NOTIFY_TO` | *(opcional)* número para avisos; por defecto el de la landing |
   | `WHATSAPP_API_VERSION` | *(opcional)* por defecto `v20.0` |
   | `WHATSAPP_BOT_IDLE_MINUTES` | *(opcional)* minutos de silencio antes de re-preguntar; por defecto 60 |
   | `PLATFORM_LEADS_ALERT_EMAIL` | *(opcional)* correo que recibe el aviso de prospecto nuevo; por defecto `pegazo.crm@gmail.com` |

5. **Webhook en Meta** (WhatsApp → Configuración → Webhooks):
   - Callback URL: `https://admineuropeatvstoreback-production.up.railway.app/webhooks/platform-leads`
   - Verify token: el valor de `WHATSAPP_BOT_VERIFY_TOKEN`
   - Suscribir el campo **messages**.

## Configurar el número en Meta (resumen)

1. En **Meta Business**, agregar el producto **WhatsApp** y registrar el número
   **dedicado** (no el del OTP/pedidos).
2. Obtener su `phone_number_id` dentro de la cuenta de WhatsApp (WABA).
3. Crear un **System User** con token permanente y permisos
   `whatsapp_business_messaging` + `whatsapp_business_management` →
   `WHATSAPP_BOT_TOKEN`.
4. Copiar el **App secret** → `WHATSAPP_BOT_APP_SECRET`.
5. Configurar el webhook (paso 5 de arriba).

## Datos de producción (ya configurados)

| Dato | Valor |
|---|---|
| Número del bot | **+57 313 327 4389** |
| `phone_number_id` del bot | `1572754179251990` |
| WABA (contiene 313 y 318) | `1465872329002069` |
| App de Meta | `captacion-pegazo` (app id `2879482779139702`) |
| Número de pedidos (NO tocar) | +57 318 905 3813 — el webhook lo ignora por `phone_number_id` |

El webhook filtra por `phone_number_id`: solo atiende el número del bot, así que el
número de confirmación de pedidos (318) queda intacto aunque comparta la misma WABA.

## Cómo probar

- **Sin WhatsApp**: Plataforma → Prospectos → **Probar bot**. Simula la conversación
  completa con el motor real.
- **Con WhatsApp** (en vivo): escribir al **+57 313 327 4389**; responde el saludo con
  la lista de tipos de negocio y va guiando hasta el cierre.

## Panel de Prospectos (CRM)

- **Conversación en tiempo real**: el detalle se refresca solo cada 4 s y el modal ya
  no se cierra al guardar estado/notas.
- **Responder al cliente**: hay un cuadro "Responder al cliente por WhatsApp". Al enviar,
  el mensaje sale por la Cloud API y el lead pasa a **modo humano** → el bot deja de
  responder automáticamente (solo guarda lo que entra). El bot vuelve a estar activo solo
  si el lead está en `NUEVO`/`EN_CURSO`.
- **Archivar / Eliminar**: botones en el detalle. Archivar lo oculta del listado activo
  (filtro *Activos / Archivados / Todos*); eliminar borra el prospecto y su conversación
  (cascade) y pide confirmación.

## Validaciones y navegación del bot (estilo tabot)

- Mensajes que no son texto ni botón (audio, imagen, sticker, ubicación…): el bot **no
  avanza**; pide escribir o usar los botones y repite la pregunta.
- Datos de registro validados y normalizados: **cédula** y **NIT** se guardan sin puntos;
  **celular** colombiano (10 dígitos, empieza por 3); **correo** con formato válido;
  **fecha** dd/mm/aaaa; **nombre** con nombre y apellido. Si algo está mal, re-pregunta con
  una pista sin perder el avance.
- **Navegación**: en cualquier momento el cliente escribe *menú* (o "principal/inicio")
  para empezar de nuevo, o *anterior* (o "atrás/volver") para regresar un paso.
- **"Tengo una duda"** ya **no escala**: abre un submenú (Sí empecemos / Menú principal /
  Hablar con una persona), así el cliente puede retomar el registro. El bot solo se calla
  (modo humano) cuando el paso es `HANDOFF` (pidió persona o alguien del equipo respondió
  desde el panel) o el negocio quedó `GANADO`/`PERDIDO`.
- **Re-enganche por inactividad**: un cron (cada 10 min) le pregunta *"¿sigues interesado?"*
  a quien dejó la conversación a medias y lleva `WHATSAPP_BOT_IDLE_MINUTES` (por defecto 60)
  sin escribir, una sola vez y solo dentro de la ventana de 24h de WhatsApp.
- **Aviso por correo**: cuando un cliente **nuevo** escribe, se envía un correo a
  `PLATFORM_LEADS_ALERT_EMAIL` (por defecto `pegazo.crm@gmail.com`) para avisar al equipo.

## Notas

- El bot responde dentro de la ventana de 24h de atención (el cliente inicia), así
  que usa mensajes libres (texto/interactivos), no plantillas. Para re-enganchar a
  alguien que respondió tarde haría falta una plantilla aprobada por Meta (mejora
  futura).
- La firma del webhook se valida con `WHATSAPP_BOT_APP_SECRET`. Si no está puesta,
  no se valida (solo se registra un aviso): ponerla en producción.
- **Fase 2 (futuro):** el clasificador de texto libre es hoy por palabras clave
  (`heuristicClassifier`). Se puede reemplazar enchufando el modelo de lenguaje de
  `platform-ai` en `handleMessage(..., classify)` para entender texto libre y
  objeciones, sin tocar el flujo.
- Los números de negocio se mapean a los verticales reales en `BUSINESS_OPTIONS`;
  "Mi negocio no está aquí" o un texto no reconocido se marca `NUEVO_TIPO` para que
  una persona cree el vertical y valide antes de activar.
