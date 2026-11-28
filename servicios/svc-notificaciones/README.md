# svc-notificaciones

Worker que convierte los eventos de dominio en mensajes de WhatsApp y correo para el comprador (RF-PED-11). No llama a los proveedores: delega en su **ambassador** (`notificaciones-ambassador`), un contenedor *sidecar* de la misma tarea que escucha en `http://localhost:9100` y aplica reintentos, timeout, interruptor de circuito, límite de tasa y métricas (patrón Ambassador). El worker no conoce las credenciales de los proveedores.

- **Módulo:** Carrito, Pedidos y Notificaciones (diagrama de contenedores 6.2, componentes en 6.3).
- **Base de datos:** esquema propio `notificaciones` dentro de la base `pedidos` (ADR-PED-01).
- **Tecnología:** Node.js 22 + TypeScript; sin API pública (solo `GET /salud` y `GET /metricas`).

## Eventos

Publica: ninguno.

Consume de la cola durable `notificaciones.transaccional` (con `notificaciones.transaccional.dlq`):

| Evento | Plantilla |
| --- | --- |
| `PagoConfirmado.v1` | `pago_confirmado` |
| `PagoRechazado.v1` | `pago_rechazado` |
| `EntregaConfirmada.v1` | `entrega_confirmada` |
| `DisputaAbierta.v1` | `disputa_abierta` (solo si trae `pedidoId`) |
| `DisputaResuelta.v1` | `disputa_resuelta` al comprador (solo si trae `pedidoId`); el vendedor recibe el aviso en vivo por `svc-tiempo-real` |
| `ReembolsoEmitido.v1` | `reembolso_emitido` |

## Flujo

1. El consumidor valida el evento contra `contratos/eventos` (Ajv).
2. `Notificador` (dominio) obtiene el contacto del comprador por el puerto `DirectorioDestinatarios` (adaptador REST a `GET /v1/interno/pedidos/:id/contacto` de `svc-pedidos`).
3. Arma un mensaje por canal con contacto y lo envía por el puerto `CanalNotificacion`, cuyo adaptador es `ClienteAmbassador` (`POST /v1/mensajes`, clave de idempotencia `<eventId>:<canal>`).
4. Registra cada envío en `notificaciones.envio` (`ENVIADO`, `FALLIDO` o `DESCARTADO`), con clave única `(event_id, canal)`: un evento repetido o reintentado solo reenvía los canales que faltan.
5. Si el ambassador responde `429`, `503` (circuito abierto) o `5xx`, el worker lanza el error y el consumidor reintenta con espera creciente; al agotar los intentos el mensaje queda en la DLQ (ESC-PED-02: 0 notificaciones perdidas). Un `4xx` (p. ej. número inválido) se registra como `DESCARTADO` sin reintentar.

## Tablas

`notificaciones.envio` y `notificaciones.migracion_aplicada` (`migraciones/001_notificaciones.sql`).

## Variables de entorno

`PORT` (salud y métricas), `DATABASE_URL`, `RABBITMQ_URL`, `PEDIDOS_URL`, `AMBASSADOR_URL` (por defecto `http://localhost:9100`), `CONTRATOS_DIR`.

## Ejecutar

```bash
docker compose up -d                                  # desde la raíz
npm run dev -w @qhatu/notificaciones-ambassador       # el sidecar
npm run dev -w @qhatu/svc-notificaciones              # el worker
```

Pruebas: `npm test -w @qhatu/svc-notificaciones`. Imagen (contexto en la raíz del monorepo): `docker build -f servicios/svc-notificaciones/Dockerfile -t qhatu/svc-notificaciones .`.
