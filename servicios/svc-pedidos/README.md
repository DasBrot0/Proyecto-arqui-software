# svc-pedidos

Carrito, checkout con validación de precio y stock en el servidor, división en subpedidos por vendedor, inicio del cobro y máquina de estados del pedido. Es el paso de Pedidos en la saga **coreografiada** de compra protegida (ADR-GLO-03, ADR-PED-02): no hay orquestador, cada módulo reacciona a los eventos.

- **Módulo:** Carrito, Pedidos y Notificaciones (diagrama de contenedores 6.2, componentes en 6.3).
- **Base de datos:** `pedidos` (PostgreSQL) y Redis para el carrito (prefijo `ped:`).
- **Tecnología:** Node.js 22 + TypeScript + Express.

## Endpoints

Todas las rutas `/v1` (excepto `/v1/interno`) exigen la cabecera `X-Usuario-Id`, que el API Gateway agrega tras validar el JWT de Cognito. Un recurso de otro usuario responde `404` (ESC-PED-06).

| Método y ruta | Descripción |
| --- | --- |
| `GET /v1/carrito` | Carrito con el precio vigente del Catálogo, agrupado por vendedor (RF-PED-01, 02) |
| `PUT /v1/carrito/items/:productoId` `{cantidad}` | Agrega o cambia la cantidad |
| `DELETE /v1/carrito/items/:productoId`, `DELETE /v1/carrito` | Quita un producto / vacía |
| `POST /v1/pedidos` (cabecera `Idempotency-Key`) | Checkout: `{direccionEntrega:{distrito,direccion}, contacto:{correo,telefono}, items?:[{productoId,cantidad,precio?}]}`. Sin `items` usa el carrito. `201` nuevo, `200` si la clave se repite, `409` si el precio cambió o no hay stock, `503` si Pagos no responde |
| `GET /v1/pedidos`, `GET /v1/pedidos/:id` | Mis pedidos (RF-PED-08) |
| `POST /v1/pedidos/:id/cancelacion` | Cancela antes del despacho (RF-PED-10) y publica `PedidoCancelado` |
| `GET /v1/vendedor/subpedidos` | Subpedidos del vendedor (RF-PED-09) |
| `POST /v1/vendedor/subpedidos/:id/listo` | El vendedor entrega el paquete al courier (`en_preparacion → enviado`) |
| `GET /v1/interno/pedidos/:id/contacto` | Interna (red privada): contacto del comprador para `svc-notificaciones` |
| `GET /salud`, `GET /metricas` | Health check del ALB y métricas Prometheus |

## Checkout (RF-PED-03 a RF-PED-05, ESC-PED-01, ESC-PED-05)

1. Si la `Idempotency-Key` ya existe para el comprador, devuelve el mismo pedido (y reintenta el cobro si no se llegó a iniciar).
2. Consulta precio y stock a `svc-catalogo` (`POST /v1/precios-stock/consultas`, nunca cacheado). El precio que manda el cliente solo sirve para detectar un cambio: si no coincide, `409`.
3. Agrupa por `vendedorId` y cotiza el envío de cada subpedido en `svc-logistica` (`POST /v1/cotizaciones`, 800 ms); si vence, usa la tarifa de respaldo por distrito (`TARIFAS_RESPALDO`).
4. Guarda pedido, subpedidos, ítems e historial en una transacción (montos en céntimos).
5. Llama a `POST /v1/cobros` de `svc-pagos` con `Idempotency-Key = pedidoId` y el detalle por subpedido. El resultado llega después por eventos.

## Estados (tabla `transicion_estado`, ESC-PED-10)

- Pedido: `pendiente_pago → pagado → entregado`, `pendiente_pago|pagado → cancelado`, `cancelado|entregado → reembolsado`.
- Subpedido: `pendiente_pago → en_preparacion → enviado → entregado`, `pendiente_pago|en_preparacion → cancelado`, `cancelado|entregado → reembolsado`.

Una transición nueva es una fila de la tabla.

## Eventos

Publica (outbox: tabla `outbox` en la misma transacción; publicador cada 1 s con `FOR UPDATE SKIP LOCKED`):

- `SubpedidoCreado.v1`: uno por subpedido al recibir `PagoConfirmado` (incluye `compradorId`).
- `PedidoCancelado.v1`: al recibir `PagoRechazado` o cuando el comprador cancela. Pagos compensa (reembolso), Catálogo repone stock y Logística anula la guía.

Consume (consumidores idempotentes: `eventId` en `evento_procesado` en la misma transacción que la transición condicional, el historial y el outbox, ADR-TAC-PED-07):

| Cola | Eventos |
| --- | --- |
| `pedidos.pago` | `PagoConfirmado.v1`, `PagoRechazado.v1` |
| `pedidos.eventos` | `EntregaConfirmada.v1`, `ReembolsoEmitido.v1`, `DisputaAbierta.v1` (subpedido `entregado` → `en_disputa`), `DisputaResuelta.v1` (a favor del vendedor vuelve a `entregado`; si no, espera `ReembolsoEmitido` → `reembolsado`) |

Cada cola es durable y tiene su `<cola>.dlq`. Los eventos se validan contra `contratos/eventos` (Ajv); un error se reintenta con espera creciente (5 intentos) y luego va a la DLQ.

## Tablas

`pedido`, `subpedido`, `item`, `historial_estado`, `transicion_estado`, `evento_procesado`, `outbox` (`migraciones/001_pedidos.sql`, aplicadas al arrancar).

## Estructura

- `src/api/rutas.ts`: controladores y middleware de identidad.
- `src/dominio/`: entidades (`pedido.ts`), máquina de estados (`estados.ts`), puertos (`puertos.ts`) y casos de uso (`casos-uso/carrito.ts`, `checkout.ts`, `saga-compra.ts`).
- `src/adaptadores/entrada/`: consumidores AMQP.
- `src/adaptadores/salida/`: `postgres/` (repositorio y unidad de trabajo), `redis/carrito-redis.ts`, `rest/clientes-rest.ts` (Catálogo, Logística, Pagos), `mensajeria/` (topología, validador, publicador outbox), `memoria/` (pruebas).

## Variables de entorno

`PORT`, `DATABASE_URL`, `RABBITMQ_URL`, `REDIS_URL`, `CATALOGO_URL`, `LOGISTICA_URL`, `PAGOS_URL`, `DISTRITO_ORIGEN`, `TARIFAS_RESPALDO`, `TARIFA_RESPALDO_POR_DEFECTO`, `CONTRATOS_DIR` (ver `.env.example`).

## Ejecutar

```bash
docker compose up -d                 # desde la raíz: dependencias locales
npm install                          # desde la raíz
npm run dev -w @qhatu/svc-pedidos    # con las variables de .env.example exportadas
```

Pruebas: `npm test -w @qhatu/svc-pedidos` (unitarias y de API con adaptadores en memoria; la de PostgreSQL se salta si no hay base). Imagen (contexto en la raíz del monorepo): `docker build -f servicios/svc-pedidos/Dockerfile -t qhatu/svc-pedidos .`.
