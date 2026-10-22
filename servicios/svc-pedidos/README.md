# svc-pedidos

Carrito, checkout con validación de precio y stock, división en subpedidos, inicio del cobro y estados del pedido. El carrito se guarda en Redis; los eventos ya procesados se registran en la tabla `evento_procesado` de la base `pedidos`, en la misma transacción que el cambio de estado (ADR-TAC-PED-07).

- **Módulo:** Carrito, Pedidos y Notificaciones (diagrama de contenedores 6.2, componentes en 6.3).
- **Base de datos:** pedidos.
- **Tecnología:** Node.js 22 + TypeScript + Express; expone `GET /salud` para el ALB.

## Eventos

Publica:

- SubpedidoCreado
- PedidoCancelado

Consume:

- PagoConfirmado
- PagoRechazado
- EntregaConfirmada

Los esquemas están en `contratos/eventos/`.

## APIs

Expone la API REST `/v1` de carrito, checkout y pedidos (por el API Gateway). Consume por REST: precios y stock de `svc-catalogo` (`contratos/apis/precios-stock.v1.yaml`), cotización de `svc-logistica` (`cotizaciones.v1.yaml`) y cobros de `svc-pagos` (`cobros.v1.yaml`).

## Estructura

`src/config` (variables de entorno), `src/api` (controladores y middlewares), `src/dominio` (entidades, reglas y casos de uso), `src/adaptadores/entrada` (consumidores AMQP), `src/adaptadores/salida` (repositorios, clientes y terceros), `src/salud`.

## Ejecutar

```bash
docker compose up -d                 # desde la raíz: dependencias locales
cp servicios/svc-pedidos/.env.example servicios/svc-pedidos/.env
npm install                          # desde la raíz
npm run dev -w @qhatu/svc-pedidos
```

Pruebas: `npm test -w @qhatu/svc-pedidos`. Imagen: `docker build -t svc-pedidos servicios/svc-pedidos`.
