# Contratos

Contratos entre módulos de Qhatu, versionados con el código (ADR-GLO-03, ADR-TAC-CAT-12). Las pruebas de cada servicio los verifican y cada servicio valida con Ajv los eventos que publica (antes de escribirlos en el outbox) y los que consume (los inválidos van a la cola de mensajes fallidos).

- `eventos/`: JSON Schema (draft 2020-12), uno por evento y versión (`<Evento>.v1.json`). Todos comparten el mismo sobre: `eventId`, `tipo`, `version`, `ocurridoEn`, `productor`, `correlationId` y `datos` (campos propios del evento). Se publican en el exchange topic `qhatu.eventos` de RabbitMQ con routing key `<Evento>.v<versión>`; cada consumidor tiene su cola durable y su cola de mensajes fallidos (`<cola>.dlq`, vía el exchange `qhatu.eventos.dlx`).
- `apis/`: OpenAPI 3.1 de las APIs REST entre módulos (`precios-stock`, `cotizaciones`, `cobros`) y, con la ampliación, `busqueda` (búsqueda híbrida y similares) y `asistente` (asistente de compra).

| Evento | Productor | Consumidores |
| --- | --- | --- |
| `PagoConfirmado` | svc-pagos | svc-pedidos, svc-catalogo, svc-notificaciones, svc-tiempo-real |
| `PagoRechazado` | svc-pagos | svc-pedidos, svc-notificaciones |
| `SubpedidoCreado` | svc-pedidos | svc-logistica, svc-tiempo-real (el aviso de svc-notificaciones al vendedor está pendiente) |
| `PedidoCancelado` | svc-pedidos | svc-pagos, svc-catalogo, svc-logistica |
| `EntregaConfirmada` | svc-logistica | svc-pagos, svc-vendedores, svc-pedidos, svc-notificaciones |
| `DisputaAbierta` (nuevo) | svc-vendedores | svc-pagos, svc-pedidos, svc-notificaciones, svc-tiempo-real |
| `DisputaResuelta` | svc-vendedores | svc-pagos, svc-pedidos, svc-notificaciones, svc-tiempo-real |
| `ReembolsoEmitido` (nuevo) | svc-pagos | svc-pedidos, svc-notificaciones |
| `VendedorSuspendido` | svc-vendedores | svc-catalogo |
| `ProductoActualizado` | svc-catalogo | svc-busqueda |
| `CuentaBancariaCambiada` | svc-pagos (pendiente) | svc-notificaciones (pendiente); hoy solo existe el contrato |

Cambios de la entrega 2:

- Nuevos `DisputaAbierta.v1` (Choreography: al abrir una disputa, Pagos suspende la liberación del subpedido) y `ReembolsoEmitido.v1` (Compensating Transaction: Pagos devolvió el dinero de un subpedido).
- Campos opcionales (cambio compatible): `items` en `PagoConfirmado` (Catálogo descuenta el stock), `compradorId` en `SubpedidoCreado` y `EntregaConfirmada` (solo quien compró puede reseñar), y `compradorId` y `subpedidos` en `POST /v1/cobros` (retención por subpedido).

Cambios de la ampliación (temas individuales 2), todos compatibles:

- `PagoConfirmado.v1`: campo opcional `vendedorIds` (svc-pagos lo llena) para que svc-tiempo-real avise en vivo a cada vendedor del pedido.
- `DisputaResuelta.v1`: campos opcionales `compradorId` (aviso en vivo al comprador) y `pedidoId` (svc-notificaciones busca el contacto del comprador por pedido, igual que con `DisputaAbierta`); svc-vendedores los llena.
- Nuevas `apis/busqueda.v1.yaml` (`modo=hibrido`, `soloConStock`, `limite` y `GET /v1/busqueda/productos/{productoId}/similares`) y `apis/asistente.v1.yaml` (`POST /v1/asistente/consultas`). Las herramientas de `catalogo-mcp` no tienen OpenAPI: su contrato son los JSON Schema que publica por MCP (`tools/list`).

Reglas: un cambio compatible agrega campos opcionales; un cambio incompatible crea una versión nueva (`v2`) y se mantienen ambas mientras existan consumidores.
