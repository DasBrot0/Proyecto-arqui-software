# notificaciones-ambassador

Contenedor **sidecar** de `svc-notificaciones` (patrón cloud **Ambassador**). Corre en la misma tarea ECS que el worker y comparte su interfaz de red: el worker llama a `http://localhost:9100` y el ambassador hace las llamadas salientes a WhatsApp Business Cloud API y al servicio de correo (Amazon SES) con las mismas políticas para todos los proveedores.

- **Módulo:** Carrito, Pedidos y Notificaciones.
- **Tecnología:** Node.js 22 + TypeScript + Express + `opossum` + `prom-client`. Sin base de datos.

## API local

| Método y ruta | Descripción |
| --- | --- |
| `POST /v1/mensajes` | `{canal:'whatsapp'\|'correo', destinatario, plantilla, datos, idempotencyKey}` → `200 {estado:'enviado', proveedorMensajeId}` |
| `GET /salud` | Estado y estado de cada interruptor (`cerrado`, `semiabierto`, `abierto`) |
| `GET /metricas` | Prometheus: `ambassador_envios_total{canal,resultado}`, `ambassador_reintentos_total`, `ambassador_duracion_segundos`, `ambassador_circuito_abierto{canal}` |

Respuestas de error: `400` mensaje inválido; `422` rechazo definitivo del proveedor (no reintentar); `429` + `Retry-After` límite de tasa; `502` proveedor sin respuesta tras los reintentos; `503 {error:'circuito_abierto'}`.

## Políticas por proveedor (en este orden)

1. **Idempotencia**: las claves recientes (24 h) devuelven el resultado anterior sin reenviar.
2. **Interruptor de circuito** (`opossum`, uno por proveedor): se abre si falla el 50% con al menos 5 solicitudes y se prueba de nuevo a los 30 s. Los rechazos definitivos (4xx) no cuentan. Mientras está abierto responde `503` de inmediato y el worker reintenta desde su cola.
3. **Límite de tasa**: cubeta de fichas por proveedor (`TASA_CAPACIDAD`, `TASA_POR_SEGUNDO`) para respetar la cuota del proveedor. Sin ficha responde `429` (no espera) para no bloquear al worker.
4. **Reintentos** con espera exponencial y *jitter* (`REINTENTOS`, `ESPERA_BASE_MS`, `ESPERA_MAXIMA_MS`) solo ante errores transitorios (timeout, 429, 5xx).
5. **Timeout** por intento (`TIMEOUT_MS`).

## Proveedores (puerto `ProveedorMensajeria`)

- `WHATSAPP_MODO=real`: `WhatsAppCloudApi` (`POST <WHATSAPP_API_URL>/messages`, plantilla aprobada, token `WHATSAPP_TOKEN`).
- `CORREO_MODO=real`: `CorreoHttp` hacia `CORREO_API_URL` (relé de Amazon SES). El adaptador con el SDK de SES se agrega detrás del mismo puerto.
- `simulado` (por defecto): latencia `SIMULADO_LATENCIA_MS` y porcentaje de fallas `SIMULADO_PORCENTAJE_FALLAS` para demostrar reintentos y la apertura del circuito.

Las credenciales llegan como variables de entorno inyectadas desde AWS Secrets Manager en la definición de la tarea; el worker nunca las ve. Ver `.env.example`.

## Ejecutar

```bash
npm run dev -w @qhatu/notificaciones-ambassador
curl -X POST localhost:9100/v1/mensajes -H 'content-type: application/json' \
  -d '{"canal":"correo","destinatario":"a@example.com","plantilla":"pago_confirmado","datos":{},"idempotencyKey":"demo-1"}'
```

Pruebas: `npm test -w @qhatu/notificaciones-ambassador`. Imagen (contexto en la raíz del monorepo): `docker build -f servicios/notificaciones-ambassador/Dockerfile -t qhatu/notificaciones-ambassador .`.
